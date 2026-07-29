/**
 * 시나리오 자동 실행 패널.
 *
 * 이 도구에서 가장 중요한 버튼이다. 현장에서 손으로 하나씩 눌러 보는 대신
 * 연결부터 프리셋 이동 검증까지 한 번에 돌리고 합격/불합격 표를 남긴다.
 *
 * 간단 모드에서는 옵션을 숨기고 버튼 하나로 만든다.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import type { ScenarioResult } from "@shared/types";
import { post } from "../api";
import { useStore } from "../store/useStore";
import { Badge, Btn, Empty, Panel } from "./ui";

const ICON = { pass: "✅", fail: "❌", warn: "⚠️", skip: "⏭️" } as const;

const VERDICT_LABEL = {
  pass: "정상",
  fail: "실패",
  warn: "확인 필요",
  skip: "건너뜀",
} as const;

export function ScenarioPanel({
  simple = false,
  onResult,
}: {
  simple?: boolean;
  onResult?: (r: ScenarioResult) => void;
}) {
  const notify = useStore((s) => s.notify);
  const autoCheck = useStore((s) => s.autoCheck);
  const setAutoCheck = useStore((s) => s.setAutoCheck);

  const [scenario, setScenario] = useState<ScenarioResult | undefined>();
  const [opts, setOpts] = useState({ movePreset: true, movePtz: true, runProbe: true });
  const [busy, setBusy] = useState(false);
  const started = useRef(false);

  const runScenario = useCallback(async (): Promise<void> => {
    setBusy(true);
    try {
      const r = await post<ScenarioResult>("/scenario/run", opts);
      setScenario(r);
      onResult?.(r);
      notify(
        r.summary.fail === 0 ? "ok" : "err",
        `점검 완료 — 정상 ${r.summary.pass} · 확인 필요 ${r.summary.warn} · 실패 ${r.summary.fail}`,
      );
    } catch (e) {
      notify("err", e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
    // opts/onResult 는 실행 시점 값을 쓰면 되므로 의존성에서 뺀다
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [notify]);

  // 연결 화면에서 "연결하고 점검하기" 를 눌러 넘어온 경우 자동으로 한 번 실행한다.
  useEffect(() => {
    if (!autoCheck || started.current) return;
    started.current = true;
    setAutoCheck(false);
    void runScenario();
  }, [autoCheck, setAutoCheck, runScenario]);

  return (
    <Panel
      title="전체 점검"
      right={
        <div className="flex items-center gap-3">
          {!simple &&
            (
              [
                ["runProbe", "프로브부터"],
                ["movePreset", "프리셋 이동"],
                ["movePtz", "PTZ 이동"],
              ] as const
            ).map(([k, label]) => (
              <label key={k} className="flex items-center gap-1 text-[11px] text-slate-400">
                <input
                  type="checkbox"
                  checked={opts[k]}
                  onChange={(e) => setOpts((p) => ({ ...p, [k]: e.target.checked }))}
                />
                {label}
              </label>
            ))}
          <Btn tone="primary" busy={busy} onClick={() => void runScenario()}>
            {simple ? "점검 시작" : "전체 점검 실행"}
          </Btn>
        </div>
      }
    >
      {!scenario ? (
        <Empty>
          연결 → 장비 정보 → 영상 4방식 → 프리셋 이동 검증 → PTZ 이동까지 순서대로 확인합니다.
          {simple ? " 30초쯤 걸립니다." : " 중간에 실패해도 멈추지 않습니다."}
        </Empty>
      ) : (
        <>
          <div className="mb-2 flex flex-wrap gap-2">
            <Badge tone="green">정상 {scenario.summary.pass}</Badge>
            <Badge tone="amber">확인 필요 {scenario.summary.warn}</Badge>
            <Badge tone="red">실패 {scenario.summary.fail}</Badge>
            {scenario.summary.skip > 0 && <Badge tone="slate">건너뜀 {scenario.summary.skip}</Badge>}
            <span className="mono ml-auto text-[10px] text-slate-500">{scenario.target}</span>
          </div>
          <table className="w-full text-[11px]">
            <tbody>
              {scenario.steps.map((s) => (
                <tr key={s.id} className="border-b border-slate-800/60 align-top">
                  <td className="w-7 py-1.5">{ICON[s.verdict]}</td>
                  <td className="w-44 py-1.5 text-slate-200">{s.label}</td>
                  {simple ? (
                    <td className="w-20 py-1.5 text-slate-400">{VERDICT_LABEL[s.verdict]}</td>
                  ) : (
                    <td className="mono w-16 py-1.5 text-slate-500">{s.durationMs}ms</td>
                  )}
                  <td className="mono py-1.5 leading-relaxed text-slate-400">{s.detail}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {simple && scenario.summary.fail + scenario.summary.warn > 0 && (
            <p className="mt-2 rounded border border-amber-700/60 bg-amber-900/20 px-2 py-1.5 text-[11px] text-amber-200">
              ⚠️ 표시가 있는 항목은 위 &quot;상세&quot; 문구를 그대로 읽어 보세요. 대부분 원인이
              적혀 있습니다. 더 파고들려면 우측 상단에서 <b>전문가</b> 모드로 바꾸세요.
            </p>
          )}
        </>
      )}
    </Panel>
  );
}
