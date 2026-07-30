/**
 * 목 카메라용 최소 RTSP 서버.
 *
 * 왜 직접 만드는가: FFmpeg 의 `-rtsp_flags listen` 은 demuxer 전용이라
 * FFmpeg 로는 생성한 영상을 RTSP 로 "서비스"할 수 없다. 그런데 RTSP 는
 * 실물 카메라에서 가장 확실하게 되는 경로라, 이걸 출장 전에 검증하지 못하면
 * 목 카메라를 만든 의미가 절반으로 줄어든다.
 *
 * 구현 범위 (앱의 FFmpeg 브릿지를 검증하기에 필요한 최소):
 *   - RTSP/1.0: OPTIONS / DESCRIBE / SETUP / PLAY / TEARDOWN / GET_PARAMETER
 *   - RTP over TCP interleaved (RFC 2326 §10.12) — UDP 는 거부해 TCP 로 유도
 *   - H.264 RTP 패킷화 (RFC 6184): 단일 NAL + FU-A 분할
 *   - Basic 인증 챌린지 (앱이 자격증명을 제대로 싣는지 확인용)
 *
 * 영상은 장면 렌더러가 그린 RGB 를 FFmpeg 로 넘겨 H.264 로 인코딩해 받는다.
 * 덕분에 RTSP 화면에서도 PTZ 좌표가 실시간으로 움직인다.
 */

import { createServer, type Server, type Socket } from "node:net";
import { spawn, type ChildProcess } from "node:child_process";
import ffmpegStatic from "ffmpeg-static";
import type { Canvas } from "./canvas.js";

const MTU = 1400;
const CLOCK = 90000;

// --- NAL 유틸 --------------------------------------------------------------

const NAL_SPS = 7;
const NAL_PPS = 8;

/** Annex-B 바이트열에서 NAL 유닛들을 잘라낸다 (시작코드 제외). */
function splitNals(buf: Buffer): { nals: Buffer[]; rest: Buffer } {
  const nals: Buffer[] = [];
  const starts: number[] = [];

  for (let i = 0; i + 2 < buf.length; i++) {
    if (buf[i] === 0 && buf[i + 1] === 0 && buf[i + 2] === 1) {
      starts.push(i);
      i += 2;
    }
  }
  if (starts.length < 2) return { nals, rest: buf };

  for (let s = 0; s < starts.length - 1; s++) {
    const from = starts[s] + 3;
    let to = starts[s + 1];
    // 4바이트 시작코드(00 00 00 01)면 앞의 0 을 NAL 에서 제외한다
    if (to > 0 && buf[to - 1] === 0) to--;
    if (to > from) nals.push(buf.subarray(from, to));
  }
  // 마지막 시작코드 이후는 아직 완성되지 않았을 수 있으므로 남겨 둔다
  return { nals, rest: buf.subarray(starts[starts.length - 1]) };
}

// --- H.264 소스 -------------------------------------------------------------

type FrameProvider = () => Canvas;

/**
 * 렌더된 RGB 프레임 → FFmpeg → Annex-B H.264 NAL 스트림.
 * 클라이언트가 하나도 없으면 인코더를 띄우지 않는다.
 */
class H264Source {
  private proc?: ChildProcess;
  private feeder?: NodeJS.Timeout;
  // subarray 결과를 다시 담으므로 제네릭이 좁혀지지 않게 명시한다.
  private tail: Buffer = Buffer.alloc(0);
  private listeners = new Set<(nals: Buffer[]) => void>();

  sps?: Buffer;
  pps?: Buffer;
  log: string[] = [];

  constructor(
    private readonly provider: FrameProvider,
    private readonly width: number,
    private readonly height: number,
    private readonly fps: number,
  ) {}

  get running(): boolean {
    return !!this.proc;
  }

  subscribe(fn: (nals: Buffer[]) => void): () => void {
    this.listeners.add(fn);
    this.start();
    return () => {
      this.listeners.delete(fn);
      if (!this.listeners.size) this.stop();
    };
  }

  start(): void {
    if (this.proc || !ffmpegStatic) return;

    const args = [
      "-loglevel", "warning",
      "-f", "rawvideo",
      "-pix_fmt", "rgb24",
      "-s", `${this.width}x${this.height}`,
      "-r", String(this.fps),
      "-i", "pipe:0",
      "-c:v", "libx264",
      "-preset", "ultrafast",
      "-tune", "zerolatency",
      "-pix_fmt", "yuv420p",
      // GOP 1초. 클라이언트는 키프레임이 와야 첫 화면을 그릴 수 있으므로
      // 이 값이 곧 "재생 버튼 누르고 기다리는 시간"의 하한이 된다.
      "-g", String(this.fps),
      // 매 IDR 앞에 SPS/PPS 를 반복해 실어 준다. 중간 접속도 바로 디코딩되도록.
      "-bsf:v", "dump_extra",
      "-f", "h264",
      "pipe:1",
    ];

    const proc = spawn(ffmpegStatic, args, { stdio: ["pipe", "pipe", "pipe"] });
    this.proc = proc;

    proc.stdout?.on("data", (chunk: Buffer) => {
      const { nals, rest } = splitNals(Buffer.concat([this.tail, chunk]));
      this.tail = rest;
      if (!nals.length) return;
      for (const n of nals) {
        const type = n[0] & 0x1f;
        if (type === NAL_SPS) this.sps = n;
        else if (type === NAL_PPS) this.pps = n;
      }
      for (const fn of this.listeners) fn(nals);
    });

    proc.stderr?.on("data", (c: Buffer) => {
      for (const line of c.toString("utf8").split(/\r?\n/)) {
        if (line.trim()) this.log.push(line.trim());
      }
      if (this.log.length > 60) this.log = this.log.slice(-60);
    });

    proc.on("exit", () => {
      if (this.proc === proc) this.proc = undefined;
    });
    // stdin 이 먼저 닫히는 경우(인코더 조기 종료) 예외로 죽지 않도록
    proc.stdin?.on("error", () => undefined);

    this.feeder = setInterval(() => {
      if (!this.proc?.stdin?.writable) return;
      // Canvas 는 Uint8Array 라 Buffer 로 복사해 넘긴다.
      const rgb = this.provider().data;
      const frame = Buffer.alloc(rgb.length);
      frame.set(rgb);
      this.proc.stdin.write(frame);
    }, Math.round(1000 / this.fps));
  }

  stop(): void {
    clearInterval(this.feeder);
    this.feeder = undefined;
    this.proc?.kill("SIGKILL");
    this.proc = undefined;
    this.tail = Buffer.alloc(0);
  }

  /** SDP 의 sprop-parameter-sets 용. 아직 못 받았으면 undefined. */
  spropParameterSets(): string | undefined {
    if (!this.sps || !this.pps) return undefined;
    return `${this.sps.toString("base64")},${this.pps.toString("base64")}`;
  }

  profileLevelId(): string {
    // SPS[1..3] = profile_idc, constraint flags, level_idc
    if (this.sps && this.sps.length >= 4) {
      return this.sps.subarray(1, 4).toString("hex");
    }
    return "42c01f";
  }
}

// --- RTP 패킷화 -------------------------------------------------------------

class RtpPacketizer {
  private seq = Math.floor(Math.random() * 30000);
  private readonly ssrc = Math.floor(Math.random() * 0xffffffff);

  /** NAL 하나를 RTP 패킷 배열로. 큰 NAL 은 FU-A 로 쪼갠다. */
  packetize(nal: Buffer, timestamp: number, last: boolean): Buffer[] {
    if (nal.length <= MTU) {
      return [this.rtp(nal, timestamp, last)];
    }

    const header = nal[0];
    const nri = header & 0x60;
    const type = header & 0x1f;
    const body = nal.subarray(1);
    const out: Buffer[] = [];
    const chunk = MTU - 2;

    for (let off = 0; off < body.length; off += chunk) {
      const slice = body.subarray(off, off + chunk);
      const isFirst = off === 0;
      const isLast = off + chunk >= body.length;
      const fu = Buffer.alloc(2 + slice.length);
      fu[0] = nri | 28; // FU-A indicator
      fu[1] = (isFirst ? 0x80 : 0) | (isLast ? 0x40 : 0) | type;
      slice.copy(fu, 2);
      out.push(this.rtp(fu, timestamp, last && isLast));
    }
    return out;
  }

  private rtp(payload: Buffer, timestamp: number, marker: boolean): Buffer {
    const pkt = Buffer.alloc(12 + payload.length);
    pkt[0] = 0x80; // V=2
    pkt[1] = (marker ? 0x80 : 0) | 96; // payload type 96 (동적)
    pkt.writeUInt16BE(this.seq & 0xffff, 2);
    this.seq = (this.seq + 1) & 0xffff;
    pkt.writeUInt32BE(timestamp >>> 0, 4);
    pkt.writeUInt32BE(this.ssrc >>> 0, 8);
    payload.copy(pkt, 12);
    return pkt;
  }
}

// --- RTSP 서버 --------------------------------------------------------------

interface Session {
  id: string;
  socket: Socket;
  rtpChannel: number;
  rtcpChannel: number;
  playing: boolean;
  unsubscribe?: () => void;
  packetizer: RtpPacketizer;
  timestamp: number;
  authed: boolean;
}

export interface RtspServerOptions {
  port: number;
  /** 바인드 주소. 목을 여러 대 띄울 때 IP 로 가르기 위해 쓴다. 기본은 모든 인터페이스. */
  host?: string;
  path: string;
  width: number;
  height: number;
  fps: number;
  provider: FrameProvider;
  /** 켜면 DESCRIBE 에서 Basic 인증을 요구한다. */
  requireAuth: () => boolean;
  credentials: () => { user: string; pass: string };
}

export class RtspServer {
  private server?: Server;
  private sessions = new Map<string, Session>();
  private source: H264Source;
  private seq = 1;

  log: string[] = [];

  constructor(private readonly opts: RtspServerOptions) {
    this.source = new H264Source(opts.provider, opts.width, opts.height, opts.fps);
  }

  get listening(): boolean {
    return !!this.server?.listening;
  }

  get clientCount(): number {
    return [...this.sessions.values()].filter((s) => s.playing).length;
  }

  get encoderLog(): string[] {
    return this.source.log;
  }

  start(): void {
    if (this.server) return;
    // SDP 에 실을 SPS/PPS 를 미리 확보해 둔다 (첫 DESCRIBE 가 곧바로 오므로).
    this.source.start();

    const host = this.opts.host ?? "0.0.0.0";
    this.server = createServer((socket) => this.onConnection(socket));
    this.server.on("error", (e) => this.note(`서버 오류: ${e.message}`));
    this.server.listen(this.opts.port, host, () =>
      this.note(`RTSP 대기 중 rtsp://${host}:${this.opts.port}${this.opts.path}`),
    );
  }

  stop(): void {
    for (const s of this.sessions.values()) {
      s.unsubscribe?.();
      s.socket.destroy();
    }
    this.sessions.clear();
    this.source.stop();
    this.server?.close();
    this.server = undefined;
  }

  private note(msg: string): void {
    this.log.push(`${new Date().toISOString().slice(11, 19)} ${msg}`);
    if (this.log.length > 80) this.log = this.log.slice(-80);
  }

  private onConnection(socket: Socket): void {
    this.note(`접속 ${socket.remoteAddress}:${socket.remotePort}`);
    socket.setNoDelay(true);

    let buf = Buffer.alloc(0);

    socket.on("data", (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      // 요청은 CRLFCRLF 로 끝난다. 여러 개가 붙어 올 수 있어 반복 처리.
      for (;;) {
        const end = buf.indexOf("\r\n\r\n");
        if (end === -1) break;
        const head = buf.subarray(0, end).toString("utf8");
        buf = buf.subarray(end + 4);
        this.handleRequest(socket, head);
      }
    });

    socket.on("error", () => undefined);
    socket.on("close", () => {
      for (const [id, s] of this.sessions) {
        if (s.socket === socket) {
          s.unsubscribe?.();
          this.sessions.delete(id);
          this.note(`세션 종료 ${id}`);
        }
      }
    });
  }

  private handleRequest(socket: Socket, head: string): void {
    const lines = head.split(/\r?\n/);
    const [method, url] = lines[0].split(/\s+/);
    const headers = new Map<string, string>();
    for (const l of lines.slice(1)) {
      const i = l.indexOf(":");
      if (i > 0) headers.set(l.slice(0, i).trim().toLowerCase(), l.slice(i + 1).trim());
    }
    const cseq = headers.get("cseq") ?? String(this.seq++);
    this.note(`${method} ${url ?? ""}`);

    const reply = (status: string, extra: string[] = [], body = ""): void => {
      const h = [`RTSP/1.0 ${status}`, `CSeq: ${cseq}`, "Server: MockCam/1.0", ...extra];
      if (body) {
        h.push("Content-Type: application/sdp", `Content-Length: ${Buffer.byteLength(body)}`);
      }
      socket.write(h.join("\r\n") + "\r\n\r\n" + body);
    };

    switch ((method ?? "").toUpperCase()) {
      case "OPTIONS":
        return reply("200 OK", [
          "Public: OPTIONS, DESCRIBE, SETUP, PLAY, TEARDOWN, GET_PARAMETER",
        ]);

      case "DESCRIBE": {
        // 자격증명이 제대로 실려 오는지 확인하기 위한 최소 챌린지
        if (this.opts.requireAuth() && !this.checkAuth(headers.get("authorization"))) {
          return reply("401 Unauthorized", ['WWW-Authenticate: Basic realm="IPCamera"']);
        }
        return reply("200 OK", [`Content-Base: ${url}/`], this.buildSdp());
      }

      case "SETUP": {
        const transport = headers.get("transport") ?? "";
        // UDP 는 지원하지 않는다. 클라이언트가 TCP 로 재시도하도록 461 을 준다.
        if (!/tcp/i.test(transport) && !/interleaved/i.test(transport)) {
          return reply("461 Unsupported Transport");
        }
        const m = /interleaved=(\d+)-(\d+)/i.exec(transport);
        const rtpChannel = m ? Number(m[1]) : 0;
        const rtcpChannel = m ? Number(m[2]) : rtpChannel + 1;

        const id = String(Math.floor(Math.random() * 90000000) + 10000000);
        this.sessions.set(id, {
          id,
          socket,
          rtpChannel,
          rtcpChannel,
          playing: false,
          packetizer: new RtpPacketizer(),
          timestamp: 0,
          authed: true,
        });
        return reply("200 OK", [
          `Transport: RTP/AVP/TCP;unicast;interleaved=${rtpChannel}-${rtcpChannel}`,
          `Session: ${id};timeout=60`,
        ]);
      }

      case "PLAY": {
        const id = (headers.get("session") ?? "").split(";")[0];
        const s = this.sessions.get(id);
        if (!s) return reply("454 Session Not Found");
        this.startPlaying(s);
        return reply("200 OK", [`Session: ${id}`, "Range: npt=0.000-", "RTP-Info: url=" + url]);
      }

      case "GET_PARAMETER":
        return reply("200 OK");

      case "TEARDOWN": {
        const id = (headers.get("session") ?? "").split(";")[0];
        const s = this.sessions.get(id);
        s?.unsubscribe?.();
        if (s) this.sessions.delete(id);
        return reply("200 OK");
      }

      default:
        return reply("501 Not Implemented");
    }
  }

  private checkAuth(header?: string): boolean {
    if (!header?.startsWith("Basic ")) return false;
    const [u, p] = Buffer.from(header.slice(6), "base64").toString("utf8").split(":");
    const { user, pass } = this.opts.credentials();
    return u === user && p === pass;
  }

  private buildSdp(): string {
    const sprop = this.source.spropParameterSets();
    const fmtp = [
      "packetization-mode=1",
      `profile-level-id=${this.source.profileLevelId()}`,
      sprop ? `sprop-parameter-sets=${sprop}` : "",
    ]
      .filter(Boolean)
      .join(";");

    return [
      "v=0",
      "o=- 0 0 IN IP4 127.0.0.1",
      "s=Mock Camera",
      "t=0 0",
      "a=control:*",
      `m=video 0 RTP/AVP 96`,
      "a=rtpmap:96 H264/90000",
      `a=fmtp:96 ${fmtp}`,
      "a=control:trackID=0",
      "",
    ].join("\r\n");
  }

  private startPlaying(s: Session): void {
    if (s.playing) return;
    s.playing = true;
    this.note(`재생 시작 ${s.id}`);

    const tsStep = Math.round(CLOCK / this.opts.fps);

    s.unsubscribe = this.source.subscribe((nals) => {
      if (s.socket.destroyed) return;

      // 한 프레임의 NAL 들은 같은 타임스탬프를 공유하고, 마지막에 marker 를 세운다.
      const videoNals = nals.filter((n) => {
        const t = n[0] & 0x1f;
        return t !== 6; // SEI 는 굳이 보내지 않는다
      });
      if (!videoNals.length) return;

      videoNals.forEach((nal, i) => {
        const isLast = i === videoNals.length - 1;
        for (const pkt of s.packetizer.packetize(nal, s.timestamp, isLast)) {
          const framing = Buffer.alloc(4);
          framing[0] = 0x24; // '$'
          framing[1] = s.rtpChannel;
          framing.writeUInt16BE(pkt.length, 2);
          s.socket.write(Buffer.concat([framing, pkt]));
        }
      });

      const hasVcl = videoNals.some((n) => {
        const t = n[0] & 0x1f;
        return t === 1 || t === 5;
      });
      if (hasVcl) s.timestamp += tsStep;
    });
  }
}
