/**
 * 시나리오 자동 실행 — 버튼 하나로 전체 점검.
 *
 * 현장 시간이 가장 비싼 자원이다. 손으로 하나씩 눌러 보는 대신
 * 연결부터 프리셋 이동 검증까지 순서대로 돌리고 합격/불합격 표를 남긴다.
 *
 * 원칙: 어떤 단계가 실패해도 다음 단계는 계속 간다. 중간에 멈추면
 * "그 뒤는 되는지 안 되는지 모르는" 상태로 출장이 끝난다.
 */

import type { ScenarioResult, ScenarioStepResult, StepVerdict } from "../../shared/types.js";
import * as session from "./session.js";
import * as device from "./device.js";
import * as preset from "./preset.js";
import * as ptz from "./ptz.js";
import * as stream from "./stream.js";
import { runProbe, diagnose } from "./probe.js";

interface Progress {
  running: boolean;
  currentStep?: string;
  steps: ScenarioStepResult[];
  result?: ScenarioResult;
}

const progress: Progress = { running: false, steps: [] };

export function getProgress(): Progress {
  return { ...progress, steps: [...progress.steps] };
}

interface StepOutcome {
  verdict: StepVerdict;
  detail: string;
  transactionId?: string;
}

async function step(
  id: string,
  label: string,
  fn: () => Promise<StepOutcome>,
): Promise<StepVerdict> {
  progress.currentStep = label;
  const started = Date.now();
  let outcome: StepOutcome;
  try {
    outcome = await fn();
  } catch (e) {
    outcome = {
      verdict: "fail",
      detail: e instanceof Error ? e.message : String(e),
    };
  }
  progress.steps.push({
    id,
    label,
    verdict: outcome.verdict,
    durationMs: Date.now() - started,
    detail: outcome.detail,
    transactionId: outcome.transactionId,
  });
  return outcome.verdict;
}

export interface ScenarioOptions {
  /** 프로브부터 다시 돌릴지. 이미 연결됐으면 건너뛴다. */
  runProbe?: boolean;
  /** 스트리밍 각 방식을 몇 ms 씩 확인할지. */
  streamTestMs?: number;
  /** 프리셋 이동을 실제로 시켜 볼지. 남의 장비면 끌 수 있다. */
  movePreset?: boolean;
  /** PTZ 방향 이동을 시켜 볼지. */
  movePtz?: boolean;
}

export async function run(opts: ScenarioOptions = {}): Promise<ScenarioResult> {
  const { streamTestMs = 4000, movePreset = true, movePtz = true } = opts;

  progress.running = true;
  progress.steps = [];
  progress.result = undefined;
  const startedAt = new Date().toISOString();
  session.ensureRecording();

  const t = session.getTarget();

  // 1. 연결 -----------------------------------------------------------------
  let connected = true;
  if (opts.runProbe !== false) {
    const verdict = await step("probe", "연결 프로브 (경로 × 인증 스윕)", async () => {
      const result = await runProbe(t);
      session.setProbe(result);
      return {
        verdict: result.winner ? "pass" : "fail",
        detail: diagnose(result),
      };
    });
    connected = verdict === "pass";
  }

  if (!connected) {
    // 연결이 안 되면 나머지는 의미가 없다. 건너뛴 사실을 명시적으로 남긴다.
    for (const [id, label] of [
      ["deviceInfo", "장비 정보"],
      ["ptzCap", "PTZ 능력"],
      ["snapshot", "스냅샷"],
      ["mjpeg", "MJPEG 스트림"],
      ["rtsp", "RTSP 스트림"],
      ["listPreset", "프리셋 목록"],
    ] as const) {
      progress.steps.push({
        id,
        label,
        verdict: "skip",
        durationMs: 0,
        detail: "연결 실패로 건너뜀",
      });
    }
    return finish(startedAt);
  }

  // 2. 장비 정보 -------------------------------------------------------------
  await step("device", "장비 정보 · 능력 조회", async () => {
    const snap = await device.collect();
    const readyIds = snap.streams.filter((s) => s.mjpegReady).map((s) => s.streamID);
    const model = snap.deviceInfo?.values.productModel ?? "?";
    const presetMax = snap.ptzCap?.presetMaxNum ?? "?";
    const detail = [
      `모델 ${model}`,
      `제품군 ${session.getFamily() ?? "?"}`,
      `프리셋 최대 ${presetMax}`,
      `스트림 ${snap.streams.length}개`,
      readyIds.length ? `MJPEG 슬롯 ${readyIds.join(", ")}` : "MJPEG 미설정",
      snap.failures.length ? `실패: ${snap.failures.map((f) => f.id).join(", ")}` : "",
    ]
      .filter(Boolean)
      .join(" · ");
    return {
      verdict: snap.deviceInfo ? (snap.failures.length ? "warn" : "pass") : "fail",
      detail,
    };
  });

  // 3. 스트리밍 4방식 ---------------------------------------------------------
  await step("snapshot", "스냅샷 (image.cgi)", async () => {
    const { tx, buffer } = await stream.snapshot();
    return {
      verdict: tx.ok ? "pass" : "fail",
      detail: tx.ok
        ? `JPEG ${buffer?.length ?? 0} bytes, ${tx.durationMs}ms`
        : tx.error ?? `HTTP ${tx.response?.status ?? "?"}`,
      transactionId: tx.id,
    };
  });

  await step("mjpeg", "MJPEG 직결 스트림", async () => {
    const s = await stream.testMjpeg(streamTestMs);
    const how =
      s.streamSource === "auto"
        ? "자동 선택"
        : s.streamSource === "manual"
          ? "수동 지정"
          : "현재 대상";
    const on = s.streamID === undefined ? "" : ` (streamID ${s.streamID} ${how})`;

    if (s.state === "ok") {
      return { verdict: "pass", detail: `${s.framesReceived} 프레임 / ${s.fps} fps${on}` };
    }

    // 판정 기준과 테스트 대상이 같아야 한다.
    // fallback = MJPEG 로 설정된 슬롯이 아예 없었다는 뜻이므로 장비 이상이 아니라 설정 문제다.
    return {
      verdict: s.streamSource === "fallback" ? "warn" : "fail",
      detail: `${s.error ?? "실패"}${on}`,
    };
  });

  await step("rtsp", "RTSP → FFmpeg 브릿지", async () => {
    const started = await stream.startRtspBridge();
    if (!started.ok) return { verdict: "fail", detail: started.error ?? "시작 실패" };

    await new Promise((r) => setTimeout(r, streamTestMs + 2000));
    const s = stream.getStatus().find((x) => x.method === "rtsp");
    const frames = s?.framesReceived ?? 0;
    stream.stopRtspBridge();

    return {
      verdict: frames > 0 ? "pass" : "fail",
      detail:
        frames > 0
          ? `${started.rtspUrl} (${started.source}) — ${frames} 프레임`
          : `${started.rtspUrl} — 프레임 없음. FFmpeg 로그: ${(s?.ffmpegLog ?? []).slice(-3).join(" | ") || "없음"}`,
    };
  });

  await step("http-h264", "HTTP H.264 스트림", async () => {
    const s = await stream.testHttpH264(Math.min(streamTestMs, 3000));
    return {
      verdict: s.state === "ok" ? "pass" : "warn",
      detail:
        s.state === "ok"
          ? `${s.bytesReceived} bytes 수신`
          : `${s.error ?? "실패"} (RTSP 가 되면 없어도 무방)`,
    };
  });

  // 4. 프리셋 ----------------------------------------------------------------
  let firstPreset: number | undefined;
  await step("listPreset", "프리셋 목록 조회", async () => {
    const r = await preset.list();
    firstPreset = r.presets[0]?.presetID;
    if (!r.tx.ok) {
      return { verdict: "fail", detail: r.tx.error ?? "조회 실패", transactionId: r.tx.id };
    }
    if (r.parsedButEmpty) {
      return {
        verdict: "warn",
        detail: "응답은 정상이나 등록된 프리셋이 0개입니다. raw 응답을 확인하세요.",
        transactionId: r.tx.id,
      };
    }
    return {
      verdict: "pass",
      detail: `${r.presets.length}개: ${r.presets.slice(0, 5).map((p) => `${p.presetID}:${p.presetName}`).join(", ")}`,
      transactionId: r.tx.id,
    };
  });

  if (movePreset && firstPreset !== undefined) {
    await step("presetInvoke", `프리셋 ${firstPreset} 이동 + 검증`, async () => {
      const r = await preset.invoke(firstPreset!);
      const verdict: StepVerdict =
        r.verdict === "moved" ? "pass" : r.verdict === "failed" ? "fail" : "warn";
      return { verdict, detail: r.detail, transactionId: r.invokeTx.id };
    });
  } else {
    progress.steps.push({
      id: "presetInvoke",
      label: "프리셋 이동",
      verdict: "skip",
      durationMs: 0,
      detail: firstPreset === undefined ? "이동할 프리셋이 없음" : "옵션에서 비활성",
    });
  }

  // 5. PTZ 조작 --------------------------------------------------------------
  if (movePtz) {
    await step("ptzMove", "PTZ 방향 이동 + 정지", async () => {
      const before = (await ptz.getPosition()).position;
      const rot = await ptz.rotate(20, 0);
      if (!rot.ok) {
        await ptz.stop();
        return { verdict: "fail", detail: rot.error ?? "rotate 실패", transactionId: rot.id };
      }
      await new Promise((r) => setTimeout(r, 1200));
      const stopTx = await ptz.stop();
      const after = (await ptz.getPosition()).position;

      if (!before || !after) {
        return {
          verdict: "warn",
          detail: "rotate/stop 은 OK. getPosition 미지원이라 이동 검증 불가 (화면으로 확인 필요).",
          transactionId: rot.id,
        };
      }
      const moved = ptz.positionsDiffer(before, after);
      return {
        verdict: moved ? "pass" : "warn",
        detail: moved
          ? `(${before.pan}, ${before.tilt}) → (${after.pan}, ${after.tilt}), stop ${stopTx.ok ? "OK" : "실패"}`
          : "OK 응답이지만 좌표 변화 없음. 한계 위치이거나 PTZ 미탑재일 수 있음.",
        transactionId: rot.id,
      };
    });
  } else {
    progress.steps.push({
      id: "ptzMove",
      label: "PTZ 방향 이동",
      verdict: "skip",
      durationMs: 0,
      detail: "옵션에서 비활성",
    });
  }

  return finish(startedAt);
}

function finish(startedAt: string): ScenarioResult {
  const steps = progress.steps;
  const summary = { pass: 0, fail: 0, warn: 0, skip: 0 };
  for (const s of steps) summary[s.verdict]++;

  const result: ScenarioResult = {
    startedAt,
    finishedAt: new Date().toISOString(),
    target: `${session.getTarget().host}:${session.getTarget().port}`,
    steps,
    summary,
  };
  progress.running = false;
  progress.currentStep = undefined;
  progress.result = result;
  return result;
}
