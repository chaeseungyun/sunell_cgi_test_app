/**
 * 스트리밍 4방식.
 *
 *   snapshot   image.cgi           단발 JPEG. 가장 단순 → 제일 먼저 확인할 것.
 *   mjpeg      video.cgi mjpegplay 카메라가 직접 주는 multipart JPEG. 그대로 중계만 한다.
 *   rtsp       video.cgi type=RTSP FFmpeg 로 MJPEG 변환 후 자체 multipart 로 재배포.
 *   http-h264  video.cgi type=HTTP multipart 안의 H.264. 수신 여부만 확인한다.
 *
 * 브라우저가 multipart/x-mixed-replace 를 네이티브로 렌더링하므로,
 * mjpeg 와 rtsp 는 결국 <img src> 하나로 화면에 뜬다.
 */

import { spawn, type ChildProcessByStdio } from "node:child_process";
import type { Readable } from "node:stream";
import type { Response } from "express";
import ffmpegStatic from "ffmpeg-static";
import type { CgiTransaction, StreamMethod, StreamMethodStatus } from "../../shared/types.js";
import { CGI_ENDPOINTS } from "../../shared/cgiSpec.js";
import * as session from "./session.js";
import * as device from "./device.js";

const SOI = Buffer.from([0xff, 0xd8]); // JPEG 시작
const EOI = Buffer.from([0xff, 0xd9]); // JPEG 끝
const BOUNDARY = "cgilabframe";
const FFMPEG_LOG_LINES = 60;

/**
 * 사용할 FFmpeg 경로.
 * 번들 바이너리가 기본이지만, 사내망에서 설치가 막혔거나 별도 빌드를 써야 하는
 * 경우를 대비해 FFMPEG_PATH 로 덮어쓸 수 있게 둔다.
 */
function ffmpegPath(): string | null {
  return process.env.FFMPEG_PATH || ffmpegStatic || null;
}

/**
 * RTSP 소켓 타임아웃 옵션 이름을 알아낸다.
 *
 * FFmpeg 5 부터 `-stimeout` 이 없어지고 `-timeout` 으로 바뀌었다.
 * 버전을 가정하면 "Unrecognized option" 으로 브릿지가 통째로 죽으므로
 * 실제 지원 목록을 한 번 조회해서 캐시한다.
 */
let timeoutFlagCache: string | null | undefined;

async function rtspTimeoutFlag(): Promise<string | null> {
  if (timeoutFlagCache !== undefined) return timeoutFlagCache;
  const bin = ffmpegPath();
  if (!bin) return (timeoutFlagCache = null);

  const help = await new Promise<string>((resolve) => {
    let out = "";
    const p = spawn(bin, ["-hide_banner", "-h", "demuxer=rtsp"], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    p.stdout.on("data", (c: Buffer) => (out += c.toString("utf8")));
    p.stderr.on("data", (c: Buffer) => (out += c.toString("utf8")));
    p.on("error", () => resolve(""));
    p.on("close", () => resolve(out));
    setTimeout(() => {
      p.kill();
      resolve(out);
    }, 5000).unref();
  });

  // 신형이 우선. 둘 다 없으면 타임아웃 옵션 없이 간다.
  if (/^\s*-timeout\s/m.test(help)) timeoutFlagCache = "-timeout";
  else if (/^\s*-stimeout\s/m.test(help)) timeoutFlagCache = "-stimeout";
  else timeoutFlagCache = null;
  return timeoutFlagCache;
}

/**
 * 스트림 응답인지 확인한다.
 *
 * 이 장비는 미지원 기능에도 HTTP 200 에 `error, Return=8` 평문을 실어 보낸다.
 * "바이트가 왔으니 성공"으로 처리하면 안 되는 이유. content-type 을 봐야 한다.
 */
function isStreamContentType(contentType: string): boolean {
  return /multipart|video\/|image\//i.test(contentType);
}

const status: Record<StreamMethod, StreamMethodStatus> = {
  snapshot: { method: "snapshot", state: "idle" },
  mjpeg: { method: "mjpeg", state: "idle" },
  rtsp: { method: "rtsp", state: "idle" },
  "http-h264": { method: "http-h264", state: "idle" },
};

export function getStatus(): StreamMethodStatus[] {
  return Object.values(status);
}

export function resetStatus(method: StreamMethod): void {
  status[method] = { method, state: "idle" };
}

/** 초당 프레임을 최근 구간 기준으로 계산한다. */
class FpsMeter {
  private start = Date.now();
  private count = 0;
  tick(n = 1): number {
    this.count += n;
    const elapsed = (Date.now() - this.start) / 1000;
    if (elapsed > 5) {
      // 오래된 구간을 버려 최신 상태를 반영
      this.start = Date.now();
      const fps = this.count / elapsed;
      this.count = 0;
      return fps;
    }
    return elapsed > 0 ? this.count / elapsed : 0;
  }
}

// ---------------------------------------------------------------------------
// 스냅샷
// ---------------------------------------------------------------------------

export async function snapshot(): Promise<{ tx: CgiTransaction; buffer?: Buffer; contentType: string }> {
  status.snapshot = { method: "snapshot", state: "testing" };

  const family = session.getFamily();
  const spec =
    family === "IPC-lite" || family === "NVR"
      ? CGI_ENDPOINTS.snapshotLite
      : CGI_ENDPOINTS.snapshot;

  let result = await session.client().fetchBinary(spec, { quality: 5 });

  // 제품군 추정이 틀렸을 수 있으니 반대쪽 형태로 한 번 더 시도한다.
  if (!result.tx.ok) {
    const alt = spec === CGI_ENDPOINTS.snapshot ? CGI_ENDPOINTS.snapshotLite : CGI_ENDPOINTS.snapshot;
    const retry = await session.client().fetchBinary(alt, { quality: 5 });
    if (retry.tx.ok) result = retry;
  }

  status.snapshot = {
    method: "snapshot",
    state: result.tx.ok ? "ok" : "failed",
    firstByteMs: result.tx.durationMs,
    bytesReceived: result.tx.response?.bodyBytes,
    contentType: result.contentType,
    error: result.tx.ok
      ? undefined
      : result.tx.error ?? `HTTP ${result.tx.response?.status ?? "?"} / ${result.contentType || "content-type 없음"}`,
  };
  return result;
}

// ---------------------------------------------------------------------------
// MJPEG 직결 중계
// ---------------------------------------------------------------------------

/** 청크에서 JPEG 시작 마커 개수를 센다. 프레임 수 추정용. */
function countSoi(chunk: Buffer): number {
  let n = 0;
  let i = chunk.indexOf(SOI, 0);
  while (i !== -1) {
    n++;
    i = chunk.indexOf(SOI, i + 2);
  }
  return n;
}

/**
 * 어느 슬롯을 왜 골랐는지 한 줄로 만든다.
 * 실패했을 때 이게 안 보이면 "무엇을 고쳐야 하는지"를 알 수 없다.
 */
function pickNote(pick: device.MjpegStreamPick): string {
  if (pick.reason) return pick.reason;
  const how =
    pick.source === "manual"
      ? "수동 지정"
      : pick.source === "auto"
        ? "MJPEG 설정 슬롯 자동 선택"
        : "현재 대상";
  return `streamID ${pick.streamID} (${how}) 로 시도했습니다`;
}

/**
 * 카메라의 MJPEG 스트림을 그대로 브라우저로 흘려보낸다.
 * 서버가 하는 일은 인증 헤더를 붙이고 CORS 를 없애 주는 것뿐이다.
 */
export async function proxyMjpeg(res: Response): Promise<void> {
  status.mjpeg = { method: "mjpeg", state: "testing" };

  const pick = await device.resolveMjpegStream();
  const { tx, stream, contentType, status: httpStatus } = await session
    .client()
    .openStream(CGI_ENDPOINTS.mjpegStream, { streamID: pick.streamID });

  if (!stream || httpStatus !== 200 || !isStreamContentType(contentType)) {
    stream?.destroy();
    status.mjpeg = {
      method: "mjpeg",
      state: "failed",
      contentType,
      streamID: pick.streamID,
      streamSource: pick.source,
      error:
        tx.error ??
        `스트림 응답이 아님 (HTTP ${httpStatus}, content-type: ${contentType || "없음"}) — ${pickNote(pick)}`,
    };
    if (!res.headersSent) res.status(502).json({ error: status.mjpeg.error, transactionId: tx.id });
    return;
  }

  // 카메라가 준 multipart content-type 을 그대로 넘긴다.
  res.writeHead(200, {
    "Content-Type": contentType || `multipart/x-mixed-replace; boundary=${BOUNDARY}`,
    "Cache-Control": "no-cache, no-store",
    Connection: "close",
    Pragma: "no-cache",
  });

  const meter = new FpsMeter();
  let frames = 0;
  let bytes = 0;

  status.mjpeg = {
    method: "mjpeg",
    state: "live",
    firstByteMs: tx.durationMs,
    contentType,
    framesReceived: 0,
    bytesReceived: 0,
    streamID: pick.streamID,
    streamSource: pick.source,
  };

  stream.on("data", (chunk: Buffer) => {
    bytes += chunk.length;
    const n = countSoi(chunk);
    if (n) frames += n;
    const fps = meter.tick(n);
    status.mjpeg = { ...status.mjpeg, framesReceived: frames, bytesReceived: bytes, fps: Number(fps.toFixed(1)) };
    res.write(chunk);
  });

  const finish = (err?: Error): void => {
    status.mjpeg = {
      ...status.mjpeg,
      state: err ? "failed" : frames > 0 ? "ok" : "failed",
      error: err?.message ?? (frames === 0 ? "연결은 됐지만 JPEG 프레임이 오지 않음" : undefined),
    };
    if (!res.writableEnded) res.end();
  };

  stream.on("end", () => finish());
  stream.on("error", (e: Error) => finish(e));
  res.on("close", () => stream.destroy());
}

/**
 * 화면 없이 MJPEG 수신만 N초간 확인한다. 시나리오 자동 실행에서 쓴다.
 * 브라우저를 열지 않고도 "프레임이 실제로 오는가"를 판정할 수 있어야 한다.
 */
export async function testMjpeg(durationMs = 4000): Promise<StreamMethodStatus> {
  status.mjpeg = { method: "mjpeg", state: "testing" };

  const pick = await device.resolveMjpegStream();
  const { tx, stream, contentType, status: httpStatus } = await session
    .client()
    .openStream(CGI_ENDPOINTS.mjpegStream, { streamID: pick.streamID });

  if (!stream || httpStatus !== 200 || !isStreamContentType(contentType)) {
    let preview = "";
    if (stream) {
      preview = await new Promise<string>((resolve) => {
        const chunks: Buffer[] = [];
        const done = (): void => resolve(Buffer.concat(chunks).subarray(0, 300).toString("utf8").trim());
        stream.on("data", (c: Buffer) => chunks.push(c));
        stream.on("end", done);
        stream.on("error", done);
        setTimeout(() => {
          stream.destroy();
          done();
        }, 1500);
      });
    }
    status.mjpeg = {
      method: "mjpeg",
      state: "failed",
      contentType,
      streamID: pick.streamID,
      streamSource: pick.source,
      error:
        tx.error ??
        (preview
          ? `스트림이 아닌 응답 — ${preview} — ${pickNote(pick)}`
          : `HTTP ${httpStatus} — ${pickNote(pick)}`),
    };
    return status.mjpeg;
  }

  let frames = 0;
  let bytes = 0;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      stream.destroy();
      resolve();
    }, durationMs);
    stream.on("data", (c: Buffer) => {
      bytes += c.length;
      frames += countSoi(c);
    });
    stream.on("end", () => {
      clearTimeout(timer);
      resolve();
    });
    stream.on("error", () => {
      clearTimeout(timer);
      resolve();
    });
  });

  status.mjpeg = {
    method: "mjpeg",
    state: frames > 0 ? "ok" : "failed",
    firstByteMs: tx.durationMs,
    framesReceived: frames,
    bytesReceived: bytes,
    fps: Number((frames / (durationMs / 1000)).toFixed(1)),
    contentType,
    streamID: pick.streamID,
    streamSource: pick.source,
    error: frames > 0 ? undefined : "연결은 됐지만 JPEG 프레임이 오지 않음",
  };
  return status.mjpeg;
}

// ---------------------------------------------------------------------------
// RTSP → FFmpeg → MJPEG 브릿지
// ---------------------------------------------------------------------------

interface Bridge {
  /** stdin 은 ignore 이므로 null 이다. */
  proc: ChildProcessByStdio<null, Readable, Readable>;
  clients: Set<Response>;
  log: string[];
  rtspUrl: string;
}

let bridge: Bridge | undefined;

/** RTSP 주소를 얻는다. CGI 조회를 먼저 시도하고, 실패하면 규칙으로 조립한다. */
export async function resolveRtspUrl(): Promise<{ url: string; source: string; tx?: CgiTransaction }> {
  const c = session.client();

  const tx = await c.request(CGI_ENDPOINTS.rtspUrl);
  const text = tx.parsed?.values.__text ?? tx.response?.bodyRaw?.trim() ?? "";
  const match = /rtsp:\/\/\S+/i.exec(text);
  if (tx.ok && match) return { url: match[0], source: "video.cgi?type=RTSP", tx };

  const proto = await c.request(CGI_ENDPOINTS.protocolInfo);
  const rule = proto.parsed?.values.rtspRule;
  if (rule) return { url: c.buildRtspUrlFromRule(rule), source: "protocolInfo 의 rtspRule", tx: proto };

  return { url: c.buildRtspUrlFromRule(), source: "문서 기본 규칙 (/snl/live/...)", tx };
}

export function getBridgeInfo(): { running: boolean; rtspUrl?: string; log: string[] } {
  return { running: !!bridge, rtspUrl: bridge?.rtspUrl, log: bridge?.log ?? [] };
}

export async function startRtspBridge(explicitUrl?: string): Promise<{ ok: boolean; rtspUrl: string; source: string; error?: string }> {
  stopRtspBridge();
  status.rtsp = { method: "rtsp", state: "testing", ffmpegLog: [] };

  const bin = ffmpegPath();
  if (!bin) {
    const error =
      "FFmpeg 바이너리를 찾을 수 없습니다. ffmpeg-static 설치를 확인하거나 FFMPEG_PATH 환경변수로 경로를 지정하세요.";
    status.rtsp = { method: "rtsp", state: "failed", error };
    return { ok: false, rtspUrl: "", source: "", error };
  }

  const resolved = explicitUrl
    ? { url: explicitUrl, source: "수동 입력" }
    : await resolveRtspUrl();
  const authed = session.client().withRtspCredentials(resolved.url);

  const tFlag = await rtspTimeoutFlag();
  const args = [
    "-loglevel", "warning",
    "-rtsp_transport", "tcp",
    ...(tFlag ? [tFlag, "8000000"] : []),
    // 첫 화면까지의 시간을 줄인다.
    // FFmpeg 기본값(analyzeduration 5초, probesize 5MB)이면 첫 프레임이 5초쯤 뒤에 나와
    // 현장에서 "고장난 줄" 알기 십상이다. RTSP 는 SDP 로 코덱을 알려 주므로
    // 길게 탐색할 이유가 없다. 다만 0 으로 두면 일부 장비에서 스트림 검출에 실패하므로
    // 안전한 하한(1초 / 0.5MB)까지만 줄인다.
    "-analyzeduration", "1000000",
    "-probesize", "500000",
    "-fflags", "nobuffer",
    "-flags", "low_delay",
    "-i", authed,
    "-an",
    "-f", "mjpeg",
    "-q:v", "6",
    "-r", "10",
    "pipe:1",
  ];

  const proc = spawn(bin, args, { stdio: ["ignore", "pipe", "pipe"] });
  const b: Bridge = { proc, clients: new Set(), log: [], rtspUrl: resolved.url };
  bridge = b;

  // 실제 실행된 명령을 로그 첫 줄에 남긴다. 현장에서 손으로 재현해 볼 수 있어야 한다.
  b.log.push(`$ ffmpeg ${args.join(" ").replace(/\/\/[^:]+:[^@]+@/, "//***:***@")}`);

  const meter = new FpsMeter();
  let buffer = Buffer.alloc(0);
  let frames = 0;

  proc.stdout.on("data", (chunk: Buffer) => {
    buffer = Buffer.concat([buffer, chunk]);
    // FFD8 ... FFD9 사이를 잘라 한 프레임으로 만든다.
    for (;;) {
      const start = buffer.indexOf(SOI);
      if (start === -1) break;
      const end = buffer.indexOf(EOI, start + 2);
      if (end === -1) {
        if (start > 0) buffer = buffer.subarray(start);
        break;
      }
      const frame = buffer.subarray(start, end + 2);
      buffer = buffer.subarray(end + 2);
      frames++;
      const fps = meter.tick(1);
      status.rtsp = {
        method: "rtsp",
        state: "live",
        framesReceived: frames,
        fps: Number(fps.toFixed(1)),
        contentType: `multipart/x-mixed-replace; boundary=${BOUNDARY}`,
        ffmpegLog: b.log.slice(-FFMPEG_LOG_LINES),
      };
      broadcast(b, frame);
    }
  });

  proc.stderr.on("data", (chunk: Buffer) => {
    for (const line of chunk.toString("utf8").split(/\r?\n/)) {
      if (line.trim()) b.log.push(line.trim());
    }
    if (b.log.length > 300) b.log.splice(0, b.log.length - 300);
    if (status.rtsp.state !== "live") {
      status.rtsp = { ...status.rtsp, ffmpegLog: b.log.slice(-FFMPEG_LOG_LINES) };
    }
  });

  proc.on("exit", (code) => {
    if (bridge !== b) return;
    status.rtsp = {
      method: "rtsp",
      state: frames > 0 ? "ok" : "failed",
      framesReceived: frames,
      // FFmpeg 로그가 곧 실패 원인이다. 반드시 화면까지 올린다.
      error: frames > 0 ? undefined : `FFmpeg 종료 (code ${code}). 아래 로그를 확인하세요.`,
      ffmpegLog: b.log.slice(-FFMPEG_LOG_LINES),
    };
    for (const c of b.clients) if (!c.writableEnded) c.end();
    b.clients.clear();
    bridge = undefined;
  });

  return { ok: true, rtspUrl: resolved.url, source: resolved.source };
}

function broadcast(b: Bridge, frame: Buffer): void {
  const header = Buffer.from(
    `--${BOUNDARY}\r\nContent-Type: image/jpeg\r\nContent-Length: ${frame.length}\r\n\r\n`,
  );
  for (const res of b.clients) {
    if (res.writableEnded) {
      b.clients.delete(res);
      continue;
    }
    res.write(header);
    res.write(frame);
    res.write("\r\n");
  }
}

export function stopRtspBridge(): void {
  if (!bridge) return;
  const b = bridge;
  bridge = undefined;
  for (const c of b.clients) if (!c.writableEnded) c.end();
  b.clients.clear();
  b.proc.kill("SIGKILL");
}

/** 브릿지가 만드는 MJPEG 를 브라우저에 연결한다. */
export function attachRtspClient(res: Response): void {
  if (!bridge) {
    res.status(409).json({ error: "RTSP 브릿지가 실행 중이 아닙니다. 먼저 시작하세요." });
    return;
  }
  res.writeHead(200, {
    "Content-Type": `multipart/x-mixed-replace; boundary=${BOUNDARY}`,
    "Cache-Control": "no-cache, no-store",
    Connection: "close",
    Pragma: "no-cache",
  });
  bridge.clients.add(res);
  res.on("close", () => bridge?.clients.delete(res));
}

// ---------------------------------------------------------------------------
// HTTP H.264 수신 확인
// ---------------------------------------------------------------------------

/** 영상을 재생하진 않고, 데이터가 실제로 흘러오는지만 N초간 확인한다. */
export async function testHttpH264(durationMs = 4000): Promise<StreamMethodStatus> {
  status["http-h264"] = { method: "http-h264", state: "testing" };

  const { tx, stream, contentType, status: httpStatus } = await session
    .client()
    .openStream(CGI_ENDPOINTS.httpH264Stream);

  if (!stream || httpStatus !== 200 || !isStreamContentType(contentType)) {
    // 스트림이 아니면 본문이 오류 평문일 가능성이 높다. 내용을 읽어 그대로 보여 준다.
    let preview = "";
    if (stream) {
      preview = await new Promise<string>((resolve) => {
        const chunks: Buffer[] = [];
        const done = (): void => resolve(Buffer.concat(chunks).subarray(0, 300).toString("utf8").trim());
        stream.on("data", (c: Buffer) => chunks.push(c));
        stream.on("end", done);
        stream.on("error", done);
        setTimeout(() => {
          stream.destroy();
          done();
        }, 1500);
      });
    }
    status["http-h264"] = {
      method: "http-h264",
      state: "failed",
      contentType,
      error:
        tx.error ??
        (preview
          ? `스트림이 아닌 응답 (content-type: ${contentType || "없음"}) — ${preview}`
          : `HTTP ${httpStatus}`),
    };
    return status["http-h264"];
  }

  let bytes = 0;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      stream.destroy();
      resolve();
    }, durationMs);
    stream.on("data", (c: Buffer) => (bytes += c.length));
    stream.on("end", () => {
      clearTimeout(timer);
      resolve();
    });
    stream.on("error", () => {
      clearTimeout(timer);
      resolve();
    });
  });

  const kbps = Math.round((bytes * 8) / durationMs);
  status["http-h264"] = {
    method: "http-h264",
    state: bytes > 0 ? "ok" : "failed",
    firstByteMs: tx.durationMs,
    bytesReceived: bytes,
    contentType,
    error: bytes > 0 ? undefined : "연결은 됐지만 데이터가 오지 않음",
  };
  if (bytes > 0) status["http-h264"].fps = kbps; // kbps 를 재활용 표시
  return status["http-h264"];
}
