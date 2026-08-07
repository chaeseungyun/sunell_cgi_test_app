/**
 * CGI 요청 클라이언트.
 *
 * 책임 세 가지:
 *  1. 스펙(데이터) + 대상 + 인자 → 실제 URL 조립
 *  2. 인증 방식 4종을 갈아 끼울 수 있게 처리 (basic / urlparam / digest / none)
 *  3. 무슨 일이 있어도 raw 응답과 소요시간을 트랜잭션으로 남기기
 *
 * 예외를 던지지 않는다. 네트워크 오류조차 ok=false 인 트랜잭션으로 돌려준다.
 * 현장에서 "왜 안 되는지"를 화면에서 봐야 하기 때문이다.
 */

import { createHash, randomBytes } from "node:crypto";
import { Readable } from "node:stream";
import type {
  CameraTarget,
  CgiEndpointSpec,
  CgiTransaction,
  ParsedKv,
} from "../../shared/types.js";
import { CREDENTIALS_MUST_BE_FIRST } from "../../shared/cgiSpec.js";
import { parseKvBody, isOkBody } from "./kvParser.js";
import { recorder } from "./recorder.js";

export type CgiArgs = Record<string, string | number | undefined>;

/** 텍스트 응답을 이 크기까지만 문자열로 보관한다. 스트림 폭주 방지. */
const MAX_TEXT_BODY = 256 * 1024;

const md5 = (s: string): string => createHash("md5").update(s, "utf8").digest("hex");

function parseDigestChallenge(header: string): Record<string, string> {
  const out: Record<string, string> = {};
  const body = header.replace(/^\s*Digest\s+/i, "");
  for (const m of body.matchAll(/(\w+)\s*=\s*(?:"([^"]*)"|([^,\s]+))/g)) {
    out[m[1].toLowerCase()] = m[2] ?? m[3] ?? "";
  }
  return out;
}

function buildDigestHeader(
  challenge: Record<string, string>,
  username: string,
  password: string,
  method: string,
  uri: string,
): string {
  const realm = challenge.realm ?? "";
  const nonce = challenge.nonce ?? "";
  const qop = challenge.qop?.split(",")[0].trim();
  const cnonce = randomBytes(8).toString("hex");
  const nc = "00000001";

  const ha1 = md5(`${username}:${realm}:${password}`);
  const ha2 = md5(`${method}:${uri}`);
  const response = qop
    ? md5(`${ha1}:${nonce}:${nc}:${cnonce}:${qop}:${ha2}`)
    : md5(`${ha1}:${nonce}:${ha2}`);

  const parts = [
    `username="${username}"`,
    `realm="${realm}"`,
    `nonce="${nonce}"`,
    `uri="${uri}"`,
    `response="${response}"`,
  ];
  if (qop) parts.push(`qop=${qop}`, `nc=${nc}`, `cnonce="${cnonce}"`);
  if (challenge.opaque) parts.push(`opaque="${challenge.opaque}"`);
  if (challenge.algorithm) parts.push(`algorithm=${challenge.algorithm}`);
  return `Digest ${parts.join(", ")}`;
}

export interface RawResponse {
  status: number;
  statusText: string;
  contentType: string;
  headers: Record<string, string>;
  /** 텍스트 응답일 때만. */
  text?: string;
  /** 바이너리 응답일 때만. */
  buffer?: Buffer;
  /** 스트림 모드일 때만. 호출부가 소비/종료 책임을 진다. */
  stream?: Readable;
  bytes: number;
  firstByteMs: number;
}

export class CgiClient {
  constructor(private readonly target: CameraTarget) {}

  get origin(): string {
    // 대상 미지정으로 뜬 경우 (TARGET_BLANK). 여기서 막지 않으면 http://:8080 같은
    // URL 이 만들어져 "Invalid URL" 로만 보인다. 무엇을 해야 하는지 알려 준다.
    if (!this.target.host) {
      throw new Error("대상 카메라가 지정되지 않았습니다. 연결 화면에서 카메라를 찾아 선택하세요.");
    }
    return `http://${this.target.host}:${this.target.port}`;
  }

  /** 스펙의 자리표시자를 실제 값으로 치환해 최종 URL 을 만든다. */
  buildUrl(spec: CgiEndpointSpec, args: CgiArgs = {}, basePathOverride?: string): string {
    const t = this.target;
    const ctx: Record<string, string> = {
      cameraID: String(t.cameraID),
      streamID: String(t.streamID),
      quality: "5",
      ...Object.fromEntries(
        Object.entries(args)
          .filter(([, v]) => v !== undefined)
          .map(([k, v]) => [k, String(v)]),
      ),
    };

    const resolve = (v: string): string =>
      v.replace(/\{(\w+)\}/g, (_, key: string) => ctx[key] ?? "");

    const ordered: [string, string][] = [];

    // 문서 2.5.1: ptz.cgi 는 userName/password 가 반드시 첫 번째·두 번째 위치.
    const credsFirst =
      t.authMode === "urlparam" && CREDENTIALS_MUST_BE_FIRST.has(spec.module);
    if (credsFirst) {
      ordered.push(["userName", t.username], ["password", t.password]);
    }

    for (const [k, v] of Object.entries(spec.params)) ordered.push([k, resolve(v)]);

    // 스펙에 없는 추가 파라미터도 그대로 실어 보낸다 (현장 임기응변용).
    for (const [k, v] of Object.entries(ctx)) {
      if (k in spec.params) continue;
      if (!(k in ctx)) continue;
      if (["cameraID", "streamID", "quality"].includes(k)) continue;
      if (ordered.some(([ok]) => ok === k)) continue;
      if (args[k] === undefined) continue;
      ordered.push([k, v]);
    }

    if (t.authMode === "urlparam" && !credsFirst) {
      ordered.push(["userName", t.username], ["password", t.password]);
    }

    const base = (basePathOverride ?? t.basePath).replace(/\/+$/, "");
    const qs = ordered
      .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
      .join("&");
    return `${this.origin}${base}/${spec.module}?${qs}`;
  }

  private baseHeaders(): Record<string, string> {
    const t = this.target;
    const h: Record<string, string> = { Accept: "*/*", "User-Agent": "cgi-camera-lab/1.0" };
    if (t.authMode === "basic") {
      const b64 = Buffer.from(`${t.username}:${t.password}`, "utf8").toString("base64");
      h.Authorization = `Basic ${b64}`;
    }
    return h;
  }

  /**
   * 저수준 요청. digest 인증이면 401 챌린지를 받아 한 번 더 보낸다.
   * mode 에 따라 본문을 텍스트/버퍼/스트림 중 무엇으로 받을지 정한다.
   */
  private async send(
    url: string,
    mode: "text" | "buffer" | "stream",
    signal: AbortSignal,
  ): Promise<{ res: RawResponse; sentHeaders: Record<string, string> }> {
    const started = performance.now();
    let headers = this.baseHeaders();

    let response = await fetch(url, { headers, signal, redirect: "follow" });

    if (response.status === 401 && this.target.authMode === "digest") {
      const challengeHeader = response.headers.get("www-authenticate");
      if (challengeHeader) {
        await response.arrayBuffer().catch(() => undefined); // 이전 본문 소비
        const u = new URL(url);
        headers = {
          ...headers,
          Authorization: buildDigestHeader(
            parseDigestChallenge(challengeHeader),
            this.target.username,
            this.target.password,
            "GET",
            u.pathname + u.search,
          ),
        };
        response = await fetch(url, { headers, signal, redirect: "follow" });
      }
    }

    const firstByteMs = Math.round(performance.now() - started);
    const resHeaders: Record<string, string> = {};
    response.headers.forEach((v, k) => (resHeaders[k] = v));

    const base = {
      status: response.status,
      statusText: response.statusText,
      contentType: response.headers.get("content-type") ?? "",
      headers: resHeaders,
      firstByteMs,
    };

    if (mode === "stream") {
      const stream = response.body
        ? Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0])
        : Readable.from([]);
      return { res: { ...base, stream, bytes: 0 }, sentHeaders: headers };
    }

    const buf = Buffer.from(await response.arrayBuffer());
    if (mode === "buffer") {
      return { res: { ...base, buffer: buf, bytes: buf.length }, sentHeaders: headers };
    }
    return {
      res: {
        ...base,
        text: buf.subarray(0, MAX_TEXT_BODY).toString("utf8"),
        bytes: buf.length,
      },
      sentHeaders: headers,
    };
  }

  /** 텍스트 응답 요청. 결과는 항상 트랜잭션으로 기록된다. */
  async request(
    spec: CgiEndpointSpec,
    args: CgiArgs = {},
    opts: { basePath?: string; label?: string } = {},
  ): Promise<CgiTransaction> {
    const url = this.buildUrl(spec, args, opts.basePath);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.target.timeoutMs);
    const started = performance.now();

    const tx: CgiTransaction = {
      id: recorder.newId(),
      ts: new Date().toISOString(),
      label: opts.label ?? spec.label,
      target: `${this.target.host}:${this.target.port}`,
      request: { method: "GET", url, authMode: this.target.authMode, headers: {} },
      durationMs: 0,
      ok: false,
    };

    try {
      const { res, sentHeaders } = await this.send(url, "text", controller.signal);
      tx.request.headers = sentHeaders;
      tx.response = {
        status: res.status,
        statusText: res.statusText,
        contentType: res.contentType,
        headers: res.headers,
        bodyRaw: res.text,
        bodyBytes: res.bytes,
      };
      tx.parsed = this.interpret(spec, res.text ?? "");
      tx.ok = res.status >= 200 && res.status < 300 && !tx.parsed.error;
      if (spec.parse === "ok" && tx.ok) tx.ok = isOkBody(res.text ?? "");
    } catch (e) {
      tx.error = e instanceof Error ? describeError(e, this.target.timeoutMs) : String(e);
    } finally {
      clearTimeout(timer);
      tx.durationMs = Math.round(performance.now() - started);
      recorder.record(tx, this.target.password);
    }
    return tx;
  }

  private interpret(spec: CgiEndpointSpec, body: string): ParsedKv {
    const parsed = parseKvBody(body);
    if (spec.parse === "text" && !Object.keys(parsed.values).length && body.trim()) {
      // RTSP URL 처럼 key=value 가 아닌 단일 문자열 응답.
      parsed.values.__text = body.trim();
    }
    return parsed;
  }

  /** 스냅샷 등 바이너리 1회 요청. */
  async fetchBinary(
    spec: CgiEndpointSpec,
    args: CgiArgs = {},
  ): Promise<{ tx: CgiTransaction; buffer?: Buffer; contentType: string }> {
    const url = this.buildUrl(spec, args);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.target.timeoutMs);
    const started = performance.now();

    const tx: CgiTransaction = {
      id: recorder.newId(),
      ts: new Date().toISOString(),
      label: spec.label,
      target: `${this.target.host}:${this.target.port}`,
      request: { method: "GET", url, authMode: this.target.authMode, headers: {} },
      durationMs: 0,
      ok: false,
    };
    let buffer: Buffer | undefined;
    let contentType = "";

    try {
      const { res, sentHeaders } = await this.send(url, "buffer", controller.signal);
      tx.request.headers = sentHeaders;
      contentType = res.contentType;
      buffer = res.buffer;
      tx.response = {
        status: res.status,
        statusText: res.statusText,
        contentType: res.contentType,
        headers: res.headers,
        bodyBytes: res.bytes,
        // 이미지가 아니면 오류 평문일 가능성이 높다. 그때는 본문을 보여 줘야 한다.
        bodyRaw: /image\//i.test(res.contentType)
          ? undefined
          : res.buffer?.subarray(0, 2048).toString("utf8"),
      };
      tx.ok = res.status === 200 && /image\//i.test(res.contentType) && res.bytes > 0;
      if (!tx.ok && tx.response.bodyRaw) tx.parsed = parseKvBody(tx.response.bodyRaw);
    } catch (e) {
      tx.error = e instanceof Error ? describeError(e, this.target.timeoutMs) : String(e);
    } finally {
      clearTimeout(timer);
      tx.durationMs = Math.round(performance.now() - started);
      recorder.record(tx, this.target.password);
    }
    return { tx, buffer, contentType };
  }

  /**
   * MJPEG 등 지속 스트림 열기.
   * 타임아웃은 "첫 응답까지"에만 걸고, 이후에는 호출부가 수명을 관리한다.
   */
  async openStream(
    spec: CgiEndpointSpec,
    args: CgiArgs = {},
  ): Promise<{ tx: CgiTransaction; stream?: Readable; contentType: string; status: number }> {
    const url = this.buildUrl(spec, args);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.target.timeoutMs);
    const started = performance.now();

    const tx: CgiTransaction = {
      id: recorder.newId(),
      ts: new Date().toISOString(),
      label: `${spec.label} (스트림 열기)`,
      target: `${this.target.host}:${this.target.port}`,
      request: { method: "GET", url, authMode: this.target.authMode, headers: {} },
      durationMs: 0,
      ok: false,
    };

    try {
      const { res, sentHeaders } = await this.send(url, "stream", controller.signal);
      clearTimeout(timer);
      tx.request.headers = sentHeaders;
      tx.response = {
        status: res.status,
        statusText: res.statusText,
        contentType: res.contentType,
        headers: res.headers,
        bodyBytes: 0,
      };
      tx.ok = res.status === 200;
      tx.durationMs = Math.round(performance.now() - started);
      recorder.record(tx, this.target.password);
      return { tx, stream: res.stream, contentType: res.contentType, status: res.status };
    } catch (e) {
      clearTimeout(timer);
      tx.error = e instanceof Error ? describeError(e, this.target.timeoutMs) : String(e);
      tx.durationMs = Math.round(performance.now() - started);
      recorder.record(tx, this.target.password);
      return { tx, contentType: "", status: 0 };
    }
  }

  /** 문서 규칙(rtsp://ip:port/snl/live/cameraid/streamid)으로 조립한 예상 주소. */
  buildRtspUrlFromRule(rule?: string, rtspPort = 554): string {
    const t = this.target;
    if (rule) {
      return rule
        .replace(/\bip\b/i, t.host)
        .replace(/\bport\b/i, String(rtspPort))
        .replace(/\bcameraid\b/i, String(t.cameraID))
        .replace(/\bstream(ed|id)\b/i, String(t.streamID));
    }
    return `rtsp://${t.host}:${rtspPort}/snl/live/${t.cameraID}/${t.streamID}`;
  }

  /** FFmpeg 에 넘길 인증 포함 RTSP 주소. */
  withRtspCredentials(rtspUrl: string): string {
    const t = this.target;
    if (!t.username) return rtspUrl;
    return rtspUrl.replace(
      /^rtsp:\/\//i,
      `rtsp://${encodeURIComponent(t.username)}:${encodeURIComponent(t.password)}@`,
    );
  }
}

/** 현장에서 원인을 바로 짚을 수 있게 오류를 사람 말로 바꾼다. */
function describeError(e: Error, timeoutMs: number): string {
  const cause = (e as { cause?: { code?: string } }).cause;
  const code = cause?.code;
  if (e.name === "AbortError" || e.name === "TimeoutError") {
    return `타임아웃 (${timeoutMs}ms 초과) — IP/포트 오류이거나 장비가 응답하지 않음`;
  }
  switch (code) {
    case "ECONNREFUSED":
      return "연결 거부 (ECONNREFUSED) — 해당 포트에 HTTP 서버가 없음";
    case "EHOSTUNREACH":
      return "호스트 도달 불가 (EHOSTUNREACH) — 다른 대역에 있거나 케이블/AP 확인 필요";
    case "ENETUNREACH":
      return "네트워크 도달 불가 (ENETUNREACH) — PC 의 IP 대역 설정 확인";
    case "ETIMEDOUT":
      return "TCP 타임아웃 (ETIMEDOUT) — 방화벽 차단 가능성";
    case "ENOTFOUND":
      return "호스트 이름 확인 실패 (ENOTFOUND)";
    case "ECONNRESET":
      return "연결이 끊김 (ECONNRESET) — 인증 실패 시 끊는 장비일 수 있음";
    default:
      return code ? `${e.message} (${code})` : e.message;
  }
}
