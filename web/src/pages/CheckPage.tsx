/**
 * 점검 탭 (간단 모드).
 *
 * 부장님이 현장에서 실제로 할 일은 셋뿐이다.
 *   1) 점검 버튼 한 번 누르기
 *   2) 영상이 나오는지 눈으로 보기
 *   3) 결과를 파일로 챙겨 오기
 * 그 셋만 이 화면에 둔다.
 */

import { useState } from "react";
import type { ScenarioResult } from "@shared/types";
import { post } from "../api";
import { useStore } from "../store/useStore";
import { Btn, Panel } from "../components/ui";
import { ScenarioPanel } from "../components/ScenarioPanel";
import { StreamsSection } from "../components/StreamsSection";

export function CheckPage() {
  const notify = useStore((s) => s.notify);
  const [scenario, setScenario] = useState<ScenarioResult | undefined>();
  const [savedFile, setSavedFile] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);

  const saveReport = async (): Promise<void> => {
    setBusy(true);
    try {
      const r = await post<{ file?: string }>("/report", { scenario });
      setSavedFile(r.file);
      notify("ok", "결과를 파일로 저장했습니다");
    } catch (e) {
      notify("err", e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3">
      <ScenarioPanel simple onResult={setScenario} />

      <StreamsSection simple />

      <Panel
        title="결과 챙기기"
        right={
          <Btn tone="primary" busy={busy} onClick={() => void saveReport()}>
            결과를 파일로 저장
          </Btn>
        }
      >
        <p className="text-[11px] leading-relaxed text-slate-400">
          지금까지 확인한 내용(장비 정보 · 점검 결과 · 실패한 요청의 원본 응답 · 성공한 요청 주소
          목록)을 문서 한 장으로 저장합니다. 돌아와서 그대로 보고서에 쓸 수 있습니다.
        </p>
        {savedFile && (
          <p className="mono mt-2 break-all rounded border border-emerald-700/60 bg-emerald-900/20 px-2 py-1.5 text-[11px] text-emerald-200">
            저장됨 → {savedFile}
          </p>
        )}
        <p className="mt-2 text-[10px] text-slate-500">
          이와 별개로 오간 모든 요청·응답은 자동으로 <code>recordings/</code> 폴더에 계속 쌓이고
          있습니다. 현장에서 뭔가 이상하면 이 폴더째로 가져오시면 됩니다.
        </p>
      </Panel>
    </div>
  );
}
