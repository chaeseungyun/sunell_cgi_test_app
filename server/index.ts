/**
 * 로컬 서버 진입점.
 *
 * 개발: Vite(5173) 가 /api 와 /proxy 를 이 서버로 넘긴다.
 * 현장: SERVE_STATIC=1 로 띄우면 빌드된 UI 까지 이 서버가 직접 서빙한다.
 *       (`npm run build` 후 `npm start` — 포트 하나만 기억하면 된다)
 */

import express from "express";
import cors from "cors";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { api, proxy } from "./routes/api.js";
import { recorder } from "./core/recorder.js";
import { WriteBlockedError } from "./services/session.js";
import { stopRtspBridge } from "./services/stream.js";
import { localSubnets } from "./services/discovery.js";

const PORT = Number(process.env.API_PORT ?? 5174);
const SERVE_STATIC = process.env.SERVE_STATIC === "1";

const app = express();
app.use(cors());
app.use(express.json({ limit: "2mb" }));

app.get("/api/health", (_req, res) => res.json({ ok: true, ts: new Date().toISOString() }));
app.use("/api", api);
app.use("/proxy", proxy);

if (SERVE_STATIC) {
  const dist = join(process.cwd(), "web", "dist");
  if (existsSync(dist)) {
    app.use(express.static(dist));
    app.get("*", (_req, res) => res.sendFile(join(dist, "index.html")));
  } else {
    console.warn("[경고] web/dist 가 없습니다. 먼저 `npm run build` 를 실행하세요.");
  }
}

// 에러 미들웨어 — 쓰기 차단은 409, 나머지는 500. 메시지는 항상 그대로 노출한다.
app.use(
  (
    err: Error,
    _req: express.Request,
    res: express.Response,
    _next: express.NextFunction,
  ): void => {
    if (err instanceof WriteBlockedError) {
      res.status(409).json({ error: err.message, code: "WRITE_DISABLED" });
      return;
    }
    console.error("[api]", err);
    res.status(500).json({ error: err.message, stack: err.stack });
  },
);

const file = recorder.start();

const server = app.listen(PORT, () => {
  console.log("");
  console.log("  CGI Camera Lab");
  console.log(`  API      http://localhost:${PORT}`);
  console.log(SERVE_STATIC ? `  UI       http://localhost:${PORT}` : `  UI       http://localhost:5173 (vite)`);
  console.log(`  기록      ${file}`);
  console.log(`  이 PC 대역 ${localSubnets().join(", ") || "(없음)"}`);
  console.log("");
});

function shutdown(): void {
  stopRtspBridge();
  recorder.stop();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500).unref();
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
