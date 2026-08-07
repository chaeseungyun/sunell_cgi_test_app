/**
 * 로컬 서버 진입점.
 *
 * 개발: Vite(5173) 가 /api 와 /proxy 를 이 서버로 넘긴다.
 * 현장: SERVE_STATIC=1 로 띄우면 빌드된 UI 까지 이 서버가 직접 서빙한다.
 *       (`npm run build` 후 `npm start` — 포트 하나만 기억하면 된다)
 */

import express from "express";
import cors from "cors";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { api, proxy } from "./routes/api.js";
import { recorder } from "./core/recorder.js";
import { getTarget, WriteBlockedError } from "./services/session.js";
import { stopRtspBridge } from "./services/stream.js";
import { localSubnets } from "./services/discovery.js";

const PORT = Number(process.env.API_PORT ?? 5174);
const SERVE_STATIC = process.env.SERVE_STATIC === "1";
const OPEN = process.env.OPEN === "1";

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

function browserCommand(url: string): [string, string[]] {
  if (process.platform === "win32") return ["cmd", ["/c", "start", "", url]];
  if (process.platform === "darwin") return ["open", [url]];
  return ["xdg-open", [url]];
}

/**
 * 기본 브라우저로 이 인스턴스의 UI 를 띄운다. OPEN=1 일 때만 동작.
 *
 * 카메라를 2대 이상 볼 때 인스턴스마다 포트가 달라, 주소를 손으로 치다 보면
 * 엉뚱한 창을 보게 된다. 각 프로세스가 자기 포트를 열게 해서 그 실수를 없앤다.
 */
function openBrowser(url: string): void {
  // 브라우저를 못 열어도 서버는 계속 떠 있어야 한다. 주소는 위에 찍혀 있다.
  const warn = (err: Error): void =>
    console.warn(`[경고] 브라우저를 열지 못했습니다 (${err.message}). ${url} 로 직접 접속하세요.`);
  try {
    const [bin, args] = browserCommand(url);
    const child = spawn(bin, args, { detached: true, stdio: "ignore" });
    // 실행 파일이 없으면 예외가 아니라 error 이벤트로 온다. 놓치면 unhandled 로 죽는다.
    child.on("error", warn);
    child.unref();
  } catch (err) {
    warn(err as Error);
  }
}

// 대상을 아직 모르면 (TARGET_BLANK) 인스턴스를 가리키는 포트를 꼬리표로 쓴다.
// 붙는 순간 setTarget 이 대상 IP 로 파일을 새로 연다.
const file = recorder.start(getTarget().host || `port${PORT}`);

const server = app.listen(PORT, () => {
  console.log("");
  console.log("  CGI Camera Lab");
  console.log(`  API      http://localhost:${PORT}`);
  console.log(SERVE_STATIC ? `  UI       http://localhost:${PORT}` : `  UI       http://localhost:5173 (vite)`);
  console.log(`  기록      ${file}`);
  console.log(`  이 PC 대역 ${localSubnets().join(", ") || "(없음)"}`);
  console.log("");

  // UI 를 이 서버가 서빙하지 않으면 열어 줄 주소가 없다 (개발 중에는 Vite 가 띄운다).
  if (OPEN && SERVE_STATIC) openBrowser(`http://localhost:${PORT}`);
});

function shutdown(): void {
  stopRtspBridge();
  recorder.stop();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500).unref();
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
