/**
 * 세션 리포트 생성.
 *
 * 출장에서 얻은 결과를 귀국 후 그대로 문서로 쓸 수 있게 Markdown 으로 뽑는다.
 * "무엇이 되고 무엇이 안 됐는지 + 안 된 것의 raw 응답"이 핵심 내용이다.
 */

import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { ScenarioResult } from "../../shared/types.js";
import { recorder, redactUrl } from "../core/recorder.js";
import * as session from "./session.js";
import * as device from "./device.js";

const VERDICT_ICON = { pass: "✅", fail: "❌", warn: "⚠️", skip: "⏭️" } as const;

function fence(body: string, lang = ""): string {
  return "```" + lang + "\n" + body.trim() + "\n```";
}

export async function build(scenario?: ScenarioResult): Promise<string> {
  const t = session.getTarget();
  const state = session.getState();
  const password = t.password;
  const lines: string[] = [];

  // 비어서 빠지는 절이 있으므로 번호는 실제로 쓴 만큼만 매긴다.
  let section = 0;
  const heading = (title: string): string => `## ${++section}. ${title}`;

  lines.push(`# CGI 카메라 현장 검증 리포트`);
  lines.push("");
  lines.push(`- 생성 시각: ${new Date().toISOString()}`);
  lines.push(`- 대상: \`${t.host}:${t.port}\``);
  lines.push(`- 접속 경로: \`${t.basePath}\` · 인증: \`${t.authMode}\``);
  lines.push(`- 채널/스트림: cameraID=${t.cameraID}, streamID=${t.streamID}`);
  lines.push(`- 제품군 판정: ${state.family ?? "미확인"}`);
  lines.push("");

  // --- 프로브 결과 ---------------------------------------------------------
  if (state.probe) {
    lines.push(heading("연결 프로브"));
    lines.push("");
    lines.push(`| 경로 | 인증 | HTTP | 소요 | 결과 |`);
    lines.push(`|---|---|---|---|---|`);
    for (const a of state.probe.attempts) {
      lines.push(
        `| \`${a.basePath}\` | ${a.authMode} | ${a.status ?? "-"} | ${a.durationMs}ms | ${a.success ? "✅ 성공" : "실패"} |`,
      );
    }
    lines.push("");
    if (state.probe.winner) {
      lines.push(`통한 조합: **경로 \`${state.probe.winner.basePath}\`, 인증 \`${state.probe.winner.authMode}\`**`);
    } else {
      lines.push(`> 통하는 조합을 찾지 못했습니다.`);
    }
    lines.push("");
  }

  // --- 장비 정보 -----------------------------------------------------------
  try {
    const snap = await device.collect();
    lines.push(heading("장비 정보"));
    lines.push("");
    if (snap.deviceInfo) {
      const v = snap.deviceInfo.values;
      lines.push(`| 항목 | 값 |`);
      lines.push(`|---|---|`);
      for (const key of [
        "productModel",
        "manufacturerName",
        "softwareVer",
        "hardwareVer",
        "MACAddress",
        "channelNum",
        "deviceType",
      ]) {
        if (v[key]) lines.push(`| ${key} | \`${v[key]}\` |`);
      }
      lines.push("");
    }

    if (snap.ptzCap) {
      const c = snap.ptzCap;
      lines.push(`**PTZ 능력** — 프리셋 최대 ${c.presetMaxNum ?? "?"}, 투어 ${c.tourMaxNum ?? "?"}, 스캔 ${c.scanMaxNum ?? "?"}`);
      lines.push("");
    }

    if (snap.streams.length) {
      lines.push(`**스트림**`);
      lines.push("");
      lines.push(`| streamID | 현재 인코더 | 현재 해상도 | 낼 수 있는 인코더 | MJPEG 직결 |`);
      lines.push(`|---|---|---|---|---|`);
      for (const s of snap.streams) {
        const mjpeg = s.mjpegReady ? "지금 가능" : s.mjpegCapable ? "전환 필요" : "불가";
        lines.push(
          `| ${s.streamID} | ${s.videoEncoderName ?? "?"} | ${s.resolution ?? "?"} | ${s.capableEncoderNames || "-"} | ${mjpeg} |`,
        );
      }
      lines.push("");

      // MJPEG 만 대상을 따로 고른다. 무엇을 왜 골랐는지 없으면 귀국 후 재구성이 안 된다.
      const pick = await device.resolveMjpegStream();
      const how =
        pick.source === "manual"
          ? "수동 지정"
          : pick.source === "auto"
            ? "자동 선택"
            : "MJPEG 슬롯 없음 — 현재 대상으로 시도";
      lines.push(
        `**MJPEG 대상 스트림**: streamID ${pick.streamID} (${how})` +
          (pick.reason ? ` — ${pick.reason}` : ""),
      );
      lines.push("");
    }

    if (snap.protocolInfo?.values.rtspRule) {
      lines.push(`**RTSP 규칙**: \`${snap.protocolInfo.values.rtspRule}\``);
      lines.push("");
    }

    if (snap.failures.length) {
      lines.push(`**조회 실패 항목**`);
      lines.push("");
      for (const f of snap.failures) lines.push(`- \`${f.id}\` — ${f.reason}`);
      lines.push("");
    }
  } catch (e) {
    lines.push(`> 장비 정보 조회 중 오류: ${e instanceof Error ? e.message : String(e)}`);
    lines.push("");
  }

  // --- 시나리오 ------------------------------------------------------------
  if (scenario) {
    lines.push(heading("자동 점검 결과"));
    lines.push("");
    const s = scenario.summary;
    lines.push(`합격 ${s.pass} · 경고 ${s.warn} · 실패 ${s.fail} · 건너뜀 ${s.skip}`);
    lines.push("");
    lines.push(`| | 항목 | 소요 | 상세 |`);
    lines.push(`|---|---|---|---|`);
    for (const st of scenario.steps) {
      const detail = st.detail.replace(/\|/g, "\\|").replace(/\n/g, " ");
      lines.push(`| ${VERDICT_ICON[st.verdict]} | ${st.label} | ${st.durationMs}ms | ${detail} |`);
    }
    lines.push("");
  }

  // --- 실패 트랜잭션 raw ----------------------------------------------------
  const failed = recorder.all().filter((tx) => !tx.ok);
  if (failed.length) {
    lines.push(heading("실패한 요청의 raw 응답"));
    lines.push("");
    lines.push(`문서와 실제 장비가 다를 때 여기가 단서가 된다.`);
    lines.push("");
    for (const tx of failed.slice(-25)) {
      lines.push(`### ${tx.label} — ${tx.response?.status ?? "네트워크 오류"}`);
      lines.push("");
      lines.push(fence(redactUrl(tx.request.url, password)));
      if (tx.error) lines.push(`오류: ${tx.error}`);
      if (tx.response?.bodyRaw) {
        lines.push("");
        lines.push(fence(tx.response.bodyRaw.slice(0, 1500)));
      }
      lines.push("");
    }
  }

  // --- 성공한 요청 목록 ------------------------------------------------------
  const okTx = recorder.all().filter((tx) => tx.ok);
  if (okTx.length) {
    lines.push(heading("성공한 요청 (URL 모음)"));
    lines.push("");
    const seen = new Set<string>();
    for (const tx of okTx) {
      const url = redactUrl(tx.request.url, password);
      if (seen.has(url)) continue;
      seen.add(url);
      lines.push(`- \`${url}\``);
    }
    lines.push("");
  }

  lines.push(`---`);
  lines.push(`기록 파일: \`${recorder.currentFile ?? "(없음)"}\` · 총 트랜잭션 ${recorder.all().length}건`);

  return lines.join("\n");
}

/** 리포트를 recordings/ 아래에 파일로 저장한다. */
export async function save(scenario?: ScenarioResult): Promise<string> {
  const md = await build(scenario);
  const dir = join(process.cwd(), "recordings");
  mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const file = join(dir, `report-${stamp}.md`);
  writeFileSync(file, md, "utf8");
  return file;
}
