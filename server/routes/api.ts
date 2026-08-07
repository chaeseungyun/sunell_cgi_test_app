/**
 * REST 라우트.
 *
 * UI 는 얇게 두고 판단은 전부 서버에서 한다. 브라우저 콘솔이 아니라
 * 서버 기록에 모든 근거가 남아야 출장 후 분석이 가능하기 때문이다.
 */

import { Router, type Request, type Response, type NextFunction } from "express";
import type { CgiEndpointSpec, CgiTransaction } from "../../shared/types.js";
import { CGI_ENDPOINTS, listEndpoints } from "../../shared/cgiSpec.js";
import { CgiClient } from "../core/cgiClient.js";
import { parseKvBody } from "../core/kvParser.js";
import { recorder } from "../core/recorder.js";
import * as session from "../services/session.js";
import * as probe from "../services/probe.js";
import * as device from "../services/device.js";
import * as preset from "../services/preset.js";
import * as ptz from "../services/ptz.js";
import * as stream from "../services/stream.js";
import * as scenario from "../services/scenario.js";
import * as report from "../services/report.js";
import * as discovery from "../services/discovery.js";

type Handler = (req: Request, res: Response) => Promise<unknown> | unknown;

/** async 핸들러의 예외를 에러 미들웨어로 넘긴다. */
const wrap =
  (fn: Handler) =>
  (req: Request, res: Response, next: NextFunction): void => {
    void Promise.resolve(fn(req, res)).catch(next);
  };

const numArg = (v: unknown, fallback: number): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
};

export const api = Router();

// --- 세션 -------------------------------------------------------------------

api.get("/state", (_req, res) => {
  res.json({
    ...session.getState(),
    recordingFile: recorder.currentFile,
    localSubnets: discovery.localSubnets(),
  });
});

api.post("/target", (req, res) => {
  const body = { ...(req.body ?? {}) };
  // null 은 "MJPEG 수동 지정 해제"를 뜻한다 (JSON 에서 undefined 는 사라져 구분이 안 된다).
  const clearMjpeg = body.mjpegStreamID === null;
  if (clearMjpeg) delete body.mjpegStreamID;

  const t = session.setTarget(body);
  if (clearMjpeg) session.clearMjpegStreamID();

  // 대상이 바뀌면 이전 장비에서 얻은 MJPEG 슬롯 판단은 무효다.
  device.invalidateStreamCache();
  res.json(t);
});

api.post("/write-mode", (req, res) => {
  session.setWriteEnabled(!!req.body?.enabled);
  res.json({ writeEnabled: session.isWriteEnabled() });
});

api.post("/session/start-recording", (_req, res) => {
  res.json({ file: recorder.start(session.getTarget().host || undefined) });
});

// --- 탐색 -------------------------------------------------------------------

api.get("/discovery/subnets", (_req, res) => res.json({ subnets: discovery.localSubnets() }));

api.post(
  "/discovery/onvif",
  wrap(async (req, res) => {
    const devices = await discovery.onvifDiscover(numArg(req.body?.timeoutMs, 4000));
    res.json({ devices });
  }),
);

api.post(
  "/discovery/scan",
  wrap(async (req, res) => {
    const subnet = String(req.body?.subnet ?? "");
    if (!subnet) return res.status(400).json({ error: "subnet 이 필요합니다 (예: 192.168.1.0/24)" });
    const devices = await discovery.portScan({
      subnet,
      ports: req.body?.ports,
      timeoutMs: numArg(req.body?.timeoutMs, 400),
    });
    res.json({ devices });
  }),
);

api.post(
  "/discovery/check",
  wrap(async (req, res) => {
    const host = String(req.body?.host ?? "");
    if (!host) return res.status(400).json({ error: "host 가 필요합니다" });
    res.json({ device: await discovery.checkHost(host) });
  }),
);

// --- 프로브 -----------------------------------------------------------------

api.post(
  "/probe",
  wrap(async (req, res) => {
    session.ensureRecording();
    const target = { ...session.getTarget(), ...(req.body?.target ?? {}) };
    const result = await probe.runProbe(target, {
      basePaths: req.body?.basePaths,
      authModes: req.body?.authModes,
      timeoutMs: req.body?.timeoutMs,
    });
    session.setProbe(result);
    res.json({ ...result, diagnosis: probe.diagnose(result) });
  }),
);

// --- 장비 정보 ---------------------------------------------------------------

api.get("/device", wrap(async (_req, res) => res.json(await device.collect())));

api.get("/device/stream-config", wrap(async (_req, res) => res.json(await device.readStreamConfig())));

api.post(
  "/device/encoder",
  wrap(async (req, res) => {
    const type = numArg(req.body?.videoEncoderType, 2);
    res.json({ tx: await device.setEncoderType(type) });
  }),
);

api.post(
  "/device/encoder/restore",
  wrap(async (_req, res) => {
    const tx = await device.restoreStreamConfig();
    res.json({ tx, restored: !!tx });
  }),
);

api.get("/device/backups", (_req, res) => res.json({ backups: session.listBackups() }));

// --- 프리셋 -----------------------------------------------------------------

api.get("/presets", wrap(async (_req, res) => res.json(await preset.list())));

api.post(
  "/presets/invoke",
  wrap(async (req, res) => {
    const id = numArg(req.body?.presetID, NaN);
    if (!Number.isFinite(id)) return res.status(400).json({ error: "presetID 가 필요합니다" });
    res.json(await preset.invoke(id, req.body?.verify !== false));
  }),
);

api.post(
  "/presets/add",
  wrap(async (req, res) => {
    const id = numArg(req.body?.presetID, NaN);
    if (!Number.isFinite(id)) return res.status(400).json({ error: "presetID 가 필요합니다" });
    res.json({ tx: await preset.add(id, String(req.body?.presetName ?? `P${id}`)) });
  }),
);

api.post(
  "/presets/delete",
  wrap(async (req, res) => {
    const id = numArg(req.body?.presetID, NaN);
    if (!Number.isFinite(id)) return res.status(400).json({ error: "presetID 가 필요합니다" });
    res.json({ tx: await preset.remove(id) });
  }),
);

// --- PTZ --------------------------------------------------------------------

api.post(
  "/ptz/rotate",
  wrap(async (req, res) =>
    res.json({ tx: await ptz.rotate(numArg(req.body?.pan, 0), numArg(req.body?.tilt, 0)) }),
  ),
);

api.post("/ptz/stop", wrap(async (_req, res) => res.json({ tx: await ptz.stop() })));

api.post(
  "/ptz/zoom",
  wrap(async (req, res) => res.json({ tx: await ptz.zoom(numArg(req.body?.direction, 1) >= 0 ? 1 : -1) })),
);

api.post(
  "/ptz/action",
  wrap(async (req, res) => {
    const action = String(req.body?.action ?? "") as ptz.SimpleAction;
    res.json({ tx: await ptz.simple(action) });
  }),
);

api.post("/ptz/set-home", wrap(async (_req, res) => res.json({ tx: await ptz.setHome() })));

api.get("/ptz/position", wrap(async (_req, res) => res.json(await ptz.getPosition())));

api.post(
  "/ptz/position",
  wrap(async (req, res) =>
    res.json({
      tx: await ptz.setPosition({
        pan: numArg(req.body?.pan, 0),
        tilt: numArg(req.body?.tilt, 0),
        zoom: numArg(req.body?.zoom, 1),
      }),
    }),
  ),
);

api.get("/ptz/position-range", wrap(async (_req, res) => res.json({ tx: await ptz.getPositionRange() })));

api.post(
  "/ptz/3d",
  wrap(async (req, res) =>
    res.json({
      tx: await ptz.position3d(
        numArg(req.body?.PontX, 0),
        numArg(req.body?.PontY, 0),
        numArg(req.body?.ZoomRate, 1),
      ),
    }),
  ),
);

// --- 스트리밍 ----------------------------------------------------------------

api.get("/stream/status", (_req, res) =>
  res.json({ methods: stream.getStatus(), bridge: stream.getBridgeInfo() }),
);

api.get(
  "/stream/snapshot",
  wrap(async (_req, res) => {
    const { tx, buffer, contentType } = await stream.snapshot();
    if (!tx.ok || !buffer) {
      return res.status(502).json({
        error: tx.error ?? `스냅샷 실패 (HTTP ${tx.response?.status ?? "?"})`,
        transactionId: tx.id,
        bodyPreview: tx.response?.bodyRaw?.slice(0, 500),
      });
    }
    res.setHeader("Content-Type", contentType || "image/jpeg");
    res.setHeader("Cache-Control", "no-store");
    res.send(buffer);
  }),
);

api.post(
  "/stream/mjpeg/test",
  wrap(async (req, res) => res.json(await stream.testMjpeg(numArg(req.body?.durationMs, 4000)))),
);

api.post(
  "/stream/rtsp/start",
  wrap(async (req, res) => res.json(await stream.startRtspBridge(req.body?.rtspUrl))),
);

api.post("/stream/rtsp/stop", (_req, res) => {
  stream.stopRtspBridge();
  res.json({ stopped: true });
});

api.get("/stream/rtsp/url", wrap(async (_req, res) => res.json(await stream.resolveRtspUrl())));

api.post(
  "/stream/h264/test",
  wrap(async (req, res) => res.json(await stream.testHttpH264(numArg(req.body?.durationMs, 4000)))),
);

// --- 시나리오 ---------------------------------------------------------------

api.post(
  "/scenario/run",
  wrap(async (req, res) => res.json(await scenario.run(req.body ?? {}))),
);

api.get("/scenario/progress", (_req, res) => res.json(scenario.getProgress()));

// --- 로그 -------------------------------------------------------------------

api.get("/logs", (req, res) => res.json({ transactions: recorder.recent(numArg(req.query.limit, 200)) }));

api.get("/logs/stream", (req, res) => {
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no",
  });
  res.write(": connected\n\n");

  const onTx = (tx: CgiTransaction): void => {
    res.write(`data: ${JSON.stringify(tx)}\n\n`);
  };
  recorder.on("transaction", onTx);

  const heartbeat = setInterval(() => res.write(": ping\n\n"), 15000);
  req.on("close", () => {
    clearInterval(heartbeat);
    recorder.off("transaction", onTx);
  });
});

api.get("/logs/:id", (req, res) => {
  const tx = recorder.find(req.params.id);
  if (!tx) return res.status(404).json({ error: "해당 트랜잭션이 없습니다" });
  res.json(tx);
});

api.post("/logs/clear", (_req, res) => {
  recorder.clear();
  res.json({ cleared: true });
});

// --- 리포트 -----------------------------------------------------------------

api.post(
  "/report",
  wrap(async (req, res) => {
    const md = await report.build(req.body?.scenario);
    const file = req.body?.save === false ? undefined : await report.save(req.body?.scenario);
    res.json({ markdown: md, file });
  }),
);

// --- 스펙 (현장 임기응변) -----------------------------------------------------

api.get("/spec", (_req, res) => res.json({ endpoints: listEndpoints() }));

/**
 * 엔드포인트 정의를 런타임에 덮어쓴다.
 * 문서와 실제 장비가 다를 때 재빌드 없이 파라미터명을 고칠 수 있어야 한다.
 */
api.put("/spec/:id", (req, res) => {
  const id = req.params.id;
  const existing = CGI_ENDPOINTS[id];
  if (!existing) return res.status(404).json({ error: `알 수 없는 엔드포인트: ${id}` });
  const patch = req.body as Partial<CgiEndpointSpec>;
  Object.assign(existing, patch, { id });
  res.json({ endpoint: existing });
});

/** 스펙에 정의된 엔드포인트를 임의 인자로 1회 실행. */
api.post(
  "/spec/:id/run",
  wrap(async (req, res) => {
    const spec = CGI_ENDPOINTS[req.params.id];
    if (!spec) return res.status(404).json({ error: `알 수 없는 엔드포인트: ${req.params.id}` });
    if (spec.write) session.assertWritable();
    res.json({ tx: await session.client().request(spec, req.body?.args ?? {}) });
  }),
);

/**
 * 완전 임의 요청 창구.
 * 스펙에 없는 URL 을 그대로 던져 볼 수 있어야 현장에서 막히지 않는다.
 */
api.post(
  "/raw",
  wrap(async (req, res) => {
    const path = String(req.body?.path ?? "");
    if (!path) return res.status(400).json({ error: "path 가 필요합니다 (예: /cgi-bin/ptz.cgi?action=stop)" });

    const t = session.getTarget();
    const client = new CgiClient(t);
    const [pathname, search = ""] = path.split("?");
    const spec: CgiEndpointSpec = {
      id: "__raw",
      label: `임의 요청 ${pathname}`,
      module: pathname.split("/").pop() as CgiEndpointSpec["module"],
      params: Object.fromEntries(new URLSearchParams(search)),
      parse: "kv",
      families: ["IPC", "IPC-lite", "NVR"],
      docRef: "-",
    };
    // basePath 는 입력 경로에서 직접 뽑는다.
    const basePath = pathname.split("/").slice(0, -1).join("/") || "/";
    const tx = await client.request(spec, {}, { basePath, label: spec.label });
    res.json({ tx, parsed: tx.response?.bodyRaw ? parseKvBody(tx.response.bodyRaw) : undefined });
  }),
);

// --- 스트림 프록시 (브라우저 <img> 가 직접 물리는 경로) -------------------------

export const proxy = Router();

proxy.get("/mjpeg", wrap(async (_req, res) => stream.proxyMjpeg(res)));
proxy.get("/rtsp", (_req, res) => stream.attachRtspClient(res));
