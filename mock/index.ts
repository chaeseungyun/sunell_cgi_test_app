/**
 * 목 카메라 서버.
 *
 * 문서(CGI Protocol Documentation-20251126)의 응답 형식을 그대로 흉내 낸다.
 * 실물이 없는 동안 이 서버가 기준 장비 역할을 한다.
 *
 *   http://127.0.0.1:8080/cgi-bin/param.cgi?action=get&type=deviceInfo
 *   http://127.0.0.1:8080/cgi-bin/ptz.cgi?action=listPreset&cameraID=1
 *   http://127.0.0.1:8080/cgi-bin/video.cgi?type=HTTP&cameraID=1&streamID=3&mjpegplay=1
 *
 * 목 자체 제어는 /mock/* 경로로 한다 (프로파일 전환, 오류 주입).
 */

import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { state, PROFILES, type MockProfile } from "./state.js";
import { renderFrame, renderCanvas, type SceneState } from "./scene.js";
import { RtspServer } from "./rtspServer.js";

const PORT = Number(process.env.MOCK_PORT ?? 8080);
const RTSP_PORT = Number(process.env.MOCK_RTSP_PORT ?? 8554);

/**
 * 바인드 주소. 기본은 모든 인터페이스 — 지금까지의 동작 그대로다.
 *
 * 목을 2대 띄울 때 127.0.0.1 / 127.0.0.2 처럼 서로 다른 주소를 주면 포트는 그대로 두고
 * IP 로만 갈라진다. 실물 현장이 "IP 다름 / 포트 같음" 이라 그 형태를 맞추기 위한 것이다.
 */
const HOST = process.env.MOCK_HOST ?? "0.0.0.0";

/** 응답·로그에 실을 주소. 0.0.0.0 은 붙을 수 없는 주소라 루프백으로 바꿔 광고한다. */
const ADVERTISE = HOST === "0.0.0.0" ? "127.0.0.1" : HOST;

const FRAME_W = 480;
const FRAME_H = 360;
const FPS = 8;
const BOUNDARY = "myboundary";

// 시작 프로파일을 환경변수로 고정한다. 목 2대를 서로 다른 기종으로 띄울 때 쓴다.
// (실행 중 전환은 POST /mock/profile 로 계속 가능하다.)
const PROFILE = process.env.MOCK_PROFILE;
if (PROFILE) {
  if (PROFILE in PROFILES) state.setProfile(PROFILE as MockProfile);
  else
    console.warn(
      `[경고] 알 수 없는 MOCK_PROFILE=${PROFILE} — 무시합니다. 쓸 수 있는 값: ${Object.keys(PROFILES).join(", ")}`,
    );
}

// 100ms 마다 PTZ 상태를 전진시킨다.
setInterval(() => state.tick(100), 100);

// ---------------------------------------------------------------------------
// 응답 헬퍼
// ---------------------------------------------------------------------------

function kv(pairs: Record<string, string | number>): string {
  return Object.entries(pairs)
    .map(([k, v]) => `${k}=${v}`)
    .join("\r\n");
}

/** 오류 주입 설정을 적용해 본문을 변형한다. */
function applyFaults(body: string): string {
  let out = body;
  if (state.faults.garbage) {
    out = `### unexpected banner line ###\r\n${out}\r\n<html>trailing junk</html>`;
  }
  if (state.faults.truncate) {
    out = out.slice(0, Math.max(8, Math.floor(out.length * 0.55)));
  }
  return out;
}

function sendText(res: ServerResponse, body: string, status = 200): void {
  const payload = Buffer.from(applyFaults(body), "utf8");
  res.writeHead(status, {
    "Content-Type": "text/plain",
    "Content-Length": payload.length,
    "Cache-Control": "no-cache",
  });
  res.end(payload);
}

function sendOk(res: ServerResponse): void {
  sendText(res, "OK");
}

/** 문서 3.2 형식의 오류 응답. */
function sendError(res: ServerResponse, code = 5): void {
  sendText(res, `error, Return=${code}`);
}

function sendJson(res: ServerResponse, obj: unknown, status = 200): void {
  const payload = Buffer.from(JSON.stringify(obj, null, 2), "utf8");
  res.writeHead(status, { "Content-Type": "application/json", "Content-Length": payload.length });
  res.end(payload);
}

// ---------------------------------------------------------------------------
// 인증
// ---------------------------------------------------------------------------

const USER = process.env.MOCK_USER ?? "admin";
const PASS = process.env.MOCK_PASS ?? "admin";

function checkAuth(req: IncomingMessage, q: URLSearchParams, module: string): string | undefined {
  const mode = state.faults.requireAuth;
  if (mode === "none") return undefined;

  const basicHeader = req.headers.authorization;
  let basicOk = false;
  if (basicHeader?.startsWith("Basic ")) {
    const [u, p] = Buffer.from(basicHeader.slice(6), "base64").toString("utf8").split(":");
    basicOk = u === USER && p === PASS;
  }

  const paramOk = q.get("userName") === USER && q.get("password") === PASS;

  // 문서 2.5.1: ptz.cgi 는 자격증명이 첫 번째·두 번째 파라미터여야 한다.
  if (paramOk && state.faults.enforceCredOrder && module === "ptz.cgi") {
    const keys = [...q.keys()];
    if (keys[0] !== "userName" || keys[1] !== "password") {
      return "ptz.cgi 는 userName/password 가 첫 번째·두 번째 파라미터여야 합니다";
    }
  }

  if (mode === "basic" && !basicOk) return "Basic 인증 필요";
  if (mode === "urlparam" && !paramOk) return "URL 파라미터 인증 필요";
  if (mode === "any" && !basicOk && !paramOk) return "인증 실패";
  return undefined;
}

function send401(res: ServerResponse, why: string): void {
  const body = Buffer.from(`error, Return=2 (${why})`, "utf8");
  res.writeHead(401, {
    "WWW-Authenticate": 'Basic realm="IPCamera"',
    "Content-Type": "text/plain",
    "Content-Length": body.length,
  });
  res.end(body);
}

// ---------------------------------------------------------------------------
// param.cgi
// ---------------------------------------------------------------------------

function handleParam(q: URLSearchParams, res: ServerResponse): void {
  const action = q.get("action") ?? "get";
  const type = q.get("type") ?? "";

  if (!state.supports(type)) return sendError(res, 8);

  if (action === "get") {
    switch (type) {
      case "deviceInfo":
        return sendText(res, kv(state.profile.deviceInfo));

      case "protocolInfo":
        return sendText(
          res,
          [
            "protocolName=ONVIF",
            "protocolVersion=v17.06",
            "protocolSoftwareVersion=v17.06_build000029",
            // 문서 원문이 '=' 앞뒤에 공백을 둔 형태라 그대로 재현한다 (파서 내성 확인).
            "rtspRule = rtsp://ip:port/snl/live/cameraid/streamed",
            `rtspExample=rtsp://${ADVERTISE}:${RTSP_PORT}/snl/live/1/1`,
            "onvifUuid=4e043800-d3d9-122f-b19a-001c27561164",
          ].join("\r\n"),
        );

      case "AVStream": {
        const id = Number(q.get("streamID") ?? 1);
        const s = state.streams.get(id);
        if (!s) return sendError(res, 6);
        return sendText(
          res,
          [
            `streamName=${s.streamName}`,
            `videoEncoderType=${s.videoEncoderType}`,
            `audioEncoderType=${s.audioEncoderType}`,
            `resolution=${s.resolution}`,
            `frameRate=${s.frameRate}`,
            `iFrameInterval=${s.iFrameInterval}`,
            `bitRateType=${s.bitRateType}`,
            `bitRate=${s.bitRate}`,
            `quality=${s.quality}`,
            "streamEncoderFlag = 0",
          ].join("\r\n"),
        );
      }

      case "streamAbility":
        return sendText(res, buildStreamAbility());

      default:
        return sendError(res, 8);
    }
  }

  if (action === "set" && type === "AVStream") {
    const id = Number(q.get("streamID") ?? 1);
    const s = state.streams.get(id);
    if (!s) return sendError(res, 6);
    const enc = q.get("videoEncoderType");
    if (enc) s.videoEncoderType = Number(enc);
    if (q.get("resolution")) s.resolution = q.get("resolution")!;
    if (q.get("frameRate")) s.frameRate = Number(q.get("frameRate"));
    if (q.get("bitRate")) s.bitRate = Number(q.get("bitRate"));
    return sendOk(res);
  }

  return sendError(res, 8);
}

/** 중첩 루프(AVStream > EncoderAbility > Resolution)를 문서 형식대로 만든다. */
function buildStreamAbility(): string {
  const ids = [...state.streams.keys()].sort((a, b) => a - b);
  const lines: string[] = [`AVStreamCount=${ids.length}`, "AVStreamBegin=1"];

  ids.forEach((id, idx) => {
    const s = state.streams.get(id)!;
    // 각 스트림이 H.265 와 MJPEG 두 가지 인코딩 능력을 갖는 것으로 흉내
    const encoders = [8, 2];
    lines.push(`streamID=${id}`);
    lines.push(`AVStreamEncoderAbilityCount=${encoders.length}`, "AVStreamEncoderAbilityBegin=1");

    encoders.forEach((enc, ei) => {
      const resolutions = enc === 2 ? ["1280*720", "640*480"] : ["1920*1080", "1280*720"];
      lines.push(`streamEncoderType=${enc}`);
      lines.push(`videoResolutionCount=${resolutions.length}`, "videoResolutionBegin=1");
      resolutions.forEach((r, ri) => {
        lines.push(`resolution=${r}`, "minFrameRate=1", `maxFrameRate=${s.frameRate}`, "minBit=200", "maxBit=4096");
        if (ri < resolutions.length - 1) lines.push(`next_videoResolutionURL=${ri + 2}`);
      });
      lines.push(`videoResolutionEnd=${resolutions.length}`);
      if (ei < encoders.length - 1) lines.push(`next_AVStreamEncoderAbilityURL=${ei + 2}`);
    });

    lines.push(`AVStreamEncoderAbilityEnd=${encoders.length}`);
    if (idx < ids.length - 1) lines.push(`next_AVStreamURL=${idx + 2}`);
  });

  lines.push(`AVStreamEnd=${ids.length}`);
  return lines.join("\r\n");
}

// ---------------------------------------------------------------------------
// ptz.cgi
// ---------------------------------------------------------------------------

function handlePtz(q: URLSearchParams, res: ServerResponse): void {
  const action = q.get("action") ?? "";
  const type = q.get("type");

  if (action === "get" && type === "ptzCap") {
    return sendText(res, kv(state.profile.ptzCap));
  }

  if (!state.supports(action)) return sendError(res, 8);

  switch (action) {
    case "rotate": {
      state.target = undefined;
      state.panSpeed = clampSpeed(Number(q.get("pan") ?? 0));
      state.tiltSpeed = clampSpeed(Number(q.get("tilt") ?? 0));
      return sendOk(res);
    }

    case "zoom":
      state.zoomSpeed = Number(q.get("pan") ?? 0) >= 0 ? 3 : -3;
      return sendOk(res);

    case "stop":
      state.stopAll();
      return sendOk(res);

    case "focusFar":
    case "focusNear":
    case "runAutoFocus":
    case "runAutoIris":
    case "irisIncrease":
    case "irisDecrease":
    case "setNorthPosition":
      return sendOk(res);

    case "goHome":
      state.stopAll();
      state.target = { pan: 0, tilt: 0, zoom: 1 };
      return sendOk(res);

    case "setHome":
      return sendOk(res);

    case "listPreset": {
      if (state.faults.emptyPresets) return sendText(res, "presetBegin=1\r\npresetEnd=0");
      const ids = [...state.presets.keys()].sort((a, b) => a - b);
      if (!ids.length) return sendText(res, "presetBegin=1\r\npresetEnd=0");
      const lines = ["presetBegin=1"];
      ids.forEach((id, i) => {
        lines.push(`presetID=${id}`, `presetName=${state.presets.get(id)!.name}`);
        if (i < ids.length - 1) lines.push(`next_presetURL=${i + 2}`);
      });
      lines.push(`presetEnd=${ids.length}`);
      return sendText(res, lines.join("\r\n"));
    }

    case "presetInvoke": {
      const id = Number(q.get("presetID"));
      if (!state.gotoPreset(id)) return sendError(res, 6);
      return sendOk(res);
    }

    case "presetAdd": {
      const id = Number(q.get("presetID"));
      const max = Number(state.profile.ptzCap.presetMaxNum ?? 16);
      if (!Number.isFinite(id) || id < 1 || id > max) return sendError(res, 6);
      state.presets.set(id, {
        name: q.get("presetName") ?? `P${id}`,
        pan: state.pan,
        tilt: state.tilt,
        zoom: state.zoom,
      });
      return sendOk(res);
    }

    case "presetDelete": {
      const id = Number(q.get("presetID"));
      if (!state.presets.delete(id)) return sendError(res, 6);
      return sendOk(res);
    }

    case "getPosition":
      return sendText(
        res,
        [
          `pan=${state.pan.toFixed(6)}`,
          `tilt=${state.tilt.toFixed(6)}`,
          `zoom=${state.zoom.toFixed(6)}`,
        ].join("\r\n"),
      );

    case "setPosition":
      state.stopAll();
      state.target = {
        pan: Number(q.get("pan") ?? state.pan),
        tilt: Number(q.get("tilt") ?? state.tilt),
        zoom: Number(q.get("zoom") ?? state.zoom),
      };
      return sendOk(res);

    case "getPositionRange":
      return sendText(
        res,
        kv({ panMin: 0, panMax: 360, tiltMin: -90, tiltMax: 90, zoomMin: 1, zoomMax: 30 }),
      );

    case "3DPosition": {
      // 화면 좌표를 각도 변화로 환산하는 시늉
      const dx = Number(q.get("PontX") ?? 0) - 50;
      const dy = Number(q.get("PontY") ?? 0) - 50;
      state.stopAll();
      state.target = {
        pan: state.pan + dx * 0.5,
        tilt: state.tilt - dy * 0.3,
        zoom: Math.max(1, Number(q.get("ZoomRate") ?? state.zoom)),
      };
      return sendOk(res);
    }

    default:
      return sendError(res, 8);
  }
}

function clampSpeed(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(-63, Math.min(63, v));
}

// ---------------------------------------------------------------------------
// image.cgi / video.cgi
// ---------------------------------------------------------------------------

function sceneState(): SceneState {
  state.frame++;
  return {
    pan: state.pan,
    tilt: state.tilt,
    zoom: state.zoom,
    presetID: state.lastPresetID,
    presetName: state.lastPresetName,
    moving: state.moving,
    profile: state.profile.name,
    model: state.profile.deviceInfo.productModel ?? "",
    frame: state.frame,
    width: FRAME_W,
    height: FRAME_H,
  };
}

function currentFrame(): Buffer {
  return renderFrame(sceneState());
}

function handleImage(q: URLSearchParams, res: ServerResponse): void {
  // lite/NVR 은 type=snap 을 요구한다. 없으면 실패시켜 제품군 차이를 재현.
  if (state.profile.snapshotNeedsType && q.get("type") !== "snap") return sendError(res, 8);

  const jpeg = currentFrame();
  res.writeHead(200, {
    "Content-Type": "image/jpeg",
    "Content-Length": jpeg.length,
    "Cache-Control": "no-cache",
  });
  res.end(jpeg);
}

function handleVideo(q: URLSearchParams, res: ServerResponse): void {
  const type = (q.get("type") ?? "").toUpperCase();

  if (type === "RTSP") {
    const url = `rtsp://${ADVERTISE}:${RTSP_PORT}/snl/live/${q.get("cameraID") ?? 1}/${q.get("streamID") ?? 1}`;
    return sendText(res, url);
  }

  if (type !== "HTTP") return sendError(res, 8);
  if (!state.supports("httpStream")) return sendError(res, 8);

  const mjpeg = q.get("mjpegplay") === "1";
  if (mjpeg) {
    if (!state.supports("mjpegStream")) return sendError(res, 8);
    // 실물과 같은 제약: 대상 스트림이 MJPEG 로 설정돼 있어야 한다.
    const sid = Number(q.get("streamID") ?? 1);
    const conf = state.streams.get(sid);
    if (!conf || conf.videoEncoderType !== 2) return sendError(res, 8);
    return streamMjpeg(res);
  }

  return streamFakeH264(res);
}

function streamMjpeg(res: ServerResponse): void {
  res.writeHead(200, {
    "Content-Type": `multipart/x-mixed-replace; boundary=${BOUNDARY}`,
    "Cache-Control": "no-cache",
    Connection: "close",
    Pragma: "no-cache",
  });

  const timer = setInterval(() => {
    if (res.writableEnded) return clearInterval(timer);
    const jpeg = currentFrame();
    res.write(`--${BOUNDARY}\r\nContent-Type: image/jpeg\r\nContent-Length: ${jpeg.length}\r\n\r\n`);
    res.write(jpeg);
    res.write("\r\n");
  }, Math.round(1000 / FPS));

  res.on("close", () => clearInterval(timer));
}

/** H.264 인코더는 없으므로 데이터 흐름만 흉내 낸다 (수신 여부 확인용). */
function streamFakeH264(res: ServerResponse): void {
  res.writeHead(200, {
    "Content-Type": `multipart/x-mixed-replace; boundary=${BOUNDARY}`,
    "Cache-Control": "no-cache",
    Connection: "close",
  });
  const chunk = Buffer.alloc(8192, 0x41);
  const timer = setInterval(() => {
    if (res.writableEnded) return clearInterval(timer);
    res.write(`--${BOUNDARY}\r\nContent-Type: video/h264\r\nContent-Length: ${chunk.length}\r\n\r\n`);
    res.write(chunk);
    res.write("\r\n");
  }, 200);
  res.on("close", () => clearInterval(timer));
}

// ---------------------------------------------------------------------------
// RTSP 서버
// ---------------------------------------------------------------------------

let rtspEnabled = process.env.MOCK_RTSP !== "0";

const rtspServer = new RtspServer({
  port: RTSP_PORT,
  host: HOST,
  path: "/snl/live/1/1",
  width: FRAME_W,
  height: FRAME_H,
  fps: FPS,
  // MJPEG·스냅샷과 같은 장면을 쓴다. RTSP 화면에서도 PTZ 가 움직인다.
  provider: () => renderCanvas(sceneState()),
  requireAuth: () => state.faults.requireAuth !== "none",
  credentials: () => ({ user: USER, pass: PASS }),
});

function startRtspSource(): void {
  if (!rtspEnabled) return;
  rtspServer.start();
}

function stopRtspSource(): void {
  rtspEnabled = false;
  rtspServer.stop();
}

// ---------------------------------------------------------------------------
// 목 제어 API
// ---------------------------------------------------------------------------

function handleMockControl(pathname: string, q: URLSearchParams, res: ServerResponse): void {
  switch (pathname) {
    case "/mock/state":
      return sendJson(res, {
        profile: state.profile.name,
        profiles: Object.keys(PROFILES),
        position: { pan: state.pan, tilt: state.tilt, zoom: state.zoom },
        moving: state.moving,
        presets: [...state.presets.entries()].map(([id, p]) => ({ id, ...p })),
        streams: [...state.streams.entries()].map(([id, s]) => ({ id, ...s })),
        faults: state.faults,
        rtsp: {
          enabled: rtspEnabled,
          listening: rtspServer.listening,
          clients: rtspServer.clientCount,
          port: RTSP_PORT,
          log: rtspServer.log.slice(-12),
          encoderLog: rtspServer.encoderLog.slice(-6),
        },
      });

    case "/mock/profile": {
      const name = q.get("name") as MockProfile;
      if (!name || !(name in PROFILES)) return sendJson(res, { error: "알 수 없는 프로파일" }, 400);
      state.setProfile(name);
      return sendJson(res, { profile: state.profile.name });
    }

    case "/mock/faults": {
      for (const [k, v] of q.entries()) {
        if (k === "requireAuth") {
          state.faults.requireAuth = v as typeof state.faults.requireAuth;
        } else if (k === "delayMs" || k === "failRate") {
          state.faults[k] = Number(v);
        } else if (k in state.faults) {
          (state.faults as unknown as Record<string, boolean>)[k] = v === "1" || v === "true";
        }
      }
      return sendJson(res, { faults: state.faults });
    }

    case "/mock/reset":
      state.reset();
      return sendJson(res, { reset: true });

    case "/mock/rtsp": {
      const on = q.get("enabled");
      if (on === "0" || on === "false") stopRtspSource();
      else if (on === "1" || on === "true") {
        rtspEnabled = true;
        startRtspSource();
      }
      return sendJson(res, {
        enabled: rtspEnabled,
        listening: rtspServer.listening,
        clients: rtspServer.clientCount,
        log: rtspServer.log.slice(-20),
        encoderLog: rtspServer.encoderLog.slice(-10),
      });
    }

    default:
      return sendJson(res, { error: "알 수 없는 목 제어 경로" }, 404);
  }
}

// ---------------------------------------------------------------------------
// 서버
// ---------------------------------------------------------------------------

const server = createServer((req, res) => {
  const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
  const pathname = url.pathname;
  const q = url.searchParams;

  if (pathname.startsWith("/mock/")) return handleMockControl(pathname, q, res);

  const module = pathname.split("/").pop() ?? "";
  const known = ["param.cgi", "ptz.cgi", "image.cgi", "video.cgi"];
  if (!pathname.startsWith("/cgi-bin/") || !known.includes(module)) {
    res.writeHead(404, { "Content-Type": "text/plain" });
    return res.end("error, Return=8");
  }

  const proceed = (): void => {
    if (state.faults.failRate > 0 && Math.random() < state.faults.failRate) {
      return sendError(res, 3);
    }
    const why = checkAuth(req, q, module);
    if (why) return send401(res, why);

    switch (module) {
      case "param.cgi":
        return handleParam(q, res);
      case "ptz.cgi":
        return handlePtz(q, res);
      case "image.cgi":
        return handleImage(q, res);
      case "video.cgi":
        return handleVideo(q, res);
    }
  };

  if (state.faults.delayMs > 0) setTimeout(proceed, state.faults.delayMs);
  else proceed();
});

server.listen(PORT, HOST, () => {
  console.log("");
  console.log("  Mock Camera (Sunell CGI 흉내)");
  console.log(`  CGI       http://${ADVERTISE}:${PORT}/cgi-bin/`);
  console.log(`  제어       http://${ADVERTISE}:${PORT}/mock/state`);
  console.log(`  계정       ${USER} / ${PASS}`);
  console.log(`  프로파일    ${state.profile.name}  (MJPEG 은 streamID=3)`);
  console.log(`  RTSP      ${rtspEnabled ? `rtsp://${ADVERTISE}:${RTSP_PORT}/snl/live/1/1` : "비활성"}`);
  console.log("");
  startRtspSource();
});

function shutdown(): void {
  stopRtspSource();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 800).unref();
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
