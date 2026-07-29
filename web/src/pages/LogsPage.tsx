/**
 * 로그·리포트 탭.
 *
 *  - 시나리오 자동 실행: 버튼 하나로 전체 점검 (현장 시간 절약)
 *  - 리포트 생성: 귀국 후 그대로 문서로 쓸 Markdown
 *  - 임의 요청: 스펙에 없는 URL 도 그대로 던져 보는 탈출구
 *  - 스펙 편집: 문서와 실제가 다를 때 재빌드 없이 파라미터명 교체
 */

import { useEffect, useState } from "react";
import type { CgiEndpointSpec, CgiTransaction, ScenarioResult } from "@shared/types";
import { get, post, put } from "../api";
import { useStore } from "../store/useStore";
import { Badge, Btn, Empty, Panel, RawBlock } from "../components/ui";
import { ScenarioPanel } from "../components/ScenarioPanel";

export function LogsPage() {
  const { notify } = useStore();

  const [scenario, setScenario] = useState<ScenarioResult | undefined>();
  const [busy, setBusy] = useState<string | undefined>();

  const [report, setReport] = useState<string | undefined>();
  const [rawPath, setRawPath] = useState("/cgi-bin/param.cgi?action=get&type=deviceInfo");
  const [rawTx, setRawTx] = useState<CgiTransaction | undefined>();

  const [specs, setSpecs] = useState<CgiEndpointSpec[]>([]);
  const [editing, setEditing] = useState<string | undefined>();
  const [draft, setDraft] = useState("");

  const run = async (key: string, fn: () => Promise<void>): Promise<void> => {
    setBusy(key);
    try {
      await fn();
    } catch (e) {
      notify("err", e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(undefined);
    }
  };

  useEffect(() => {
    void get<{ endpoints: CgiEndpointSpec[] }>("/spec")
      .then((r) => setSpecs(r.endpoints))
      .catch(() => undefined);
  }, []);

  return (
    <div className="space-y-3">
      {/* --- 시나리오 (공용 컴포넌트) --- */}
      <ScenarioPanel onResult={setScenario} />

      <div className="grid gap-3 xl:grid-cols-2">
        {/* --- 리포트 --- */}
        <Panel
          title="세션 리포트"
          right={
            <Btn
              busy={busy === "report"}
              onClick={() =>
                void run("report", async () => {
                  const r = await post<{ markdown: string; file?: string }>("/report", { scenario });
                  setReport(r.markdown);
                  notify("ok", r.file ? `저장: ${r.file}` : "리포트를 생성했습니다");
                })
              }
            >
              Markdown 생성 + 저장
            </Btn>
          }
        >
          {report ? (
            <>
              <div className="mb-2 flex gap-2">
                <Btn
                  tone="ghost"
                  onClick={() => {
                    void navigator.clipboard.writeText(report);
                    notify("ok", "클립보드에 복사했습니다");
                  }}
                >
                  복사
                </Btn>
              </div>
              <pre className="mono max-h-96 overflow-auto whitespace-pre-wrap rounded bg-black/50 p-2 text-[10px] text-slate-300">
                {report}
              </pre>
            </>
          ) : (
            <Empty>
              지금까지의 프로브 결과·장비 정보·점검 결과와 실패한 요청의 raw 응답을 하나의 문서로
              묶습니다. recordings/ 폴더에 저장됩니다.
            </Empty>
          )}
        </Panel>

        {/* --- 임의 요청 --- */}
        <Panel title="임의 요청 (탈출구)">
          <p className="mb-2 text-[11px] text-slate-500">
            스펙에 없는 URL 을 그대로 보냅니다. 문서와 실제 장비가 다를 때 여기서 직접 시도하세요.
            현재 접속 정보(IP·포트·인증)가 자동으로 적용됩니다.
          </p>
          <div className="flex gap-2">
            <input
              value={rawPath}
              onChange={(e) => setRawPath(e.target.value)}
              className="mono flex-1 text-[12px]"
              placeholder="/cgi-bin/ptz.cgi?action=stop&cameraID=1"
            />
            <Btn
              tone="primary"
              busy={busy === "raw"}
              onClick={() =>
                void run("raw", async () => {
                  const r = await post<{ tx: CgiTransaction }>("/raw", { path: rawPath });
                  setRawTx(r.tx);
                  notify(r.tx.ok ? "ok" : "err", r.tx.ok ? "요청 성공" : (r.tx.error ?? `HTTP ${r.tx.response?.status}`));
                })
              }
            >
              전송
            </Btn>
          </div>
          {rawTx && (
            <div className="mt-2">
              <div className="flex items-center gap-2 text-[11px]">
                <Badge tone={rawTx.ok ? "green" : "red"}>{rawTx.response?.status ?? "ERR"}</Badge>
                <span className="mono text-slate-400">{rawTx.durationMs}ms</span>
                <span className="mono truncate text-slate-500">{rawTx.response?.contentType}</span>
              </div>
              <pre className="mono mt-1 max-h-64 overflow-auto whitespace-pre-wrap break-all rounded bg-black/50 p-2 text-[11px] text-slate-300">
                {rawTx.error ?? rawTx.response?.bodyRaw ?? "(본문 없음)"}
              </pre>
            </div>
          )}
        </Panel>
      </div>

      {/* --- 스펙 편집 --- */}
      <Panel title="CGI 스펙 (현장 임기응변용 편집)">
        <p className="mb-2 text-[11px] text-slate-500">
          엔드포인트 정의를 런타임에 덮어씁니다. 실제 장비의 파라미터명이 문서와 다르면 여기서
          고쳐 즉시 재시도할 수 있습니다 (재빌드 불필요). 서버를 다시 켜면 원래 정의로 돌아갑니다.
        </p>
        <div className="max-h-80 overflow-y-auto">
          <table className="w-full text-[11px]">
            <thead className="sticky top-0 bg-slate-900 text-slate-400">
              <tr className="border-b border-slate-700">
                <th className="py-1 text-left">ID</th>
                <th className="py-1 text-left">모듈</th>
                <th className="py-1 text-left">파라미터</th>
                <th className="py-1 text-left">지원</th>
                <th className="py-1 text-left">문서</th>
                <th />
              </tr>
            </thead>
            <tbody className="mono">
              {specs.map((s) => (
                <tr key={s.id} className="border-b border-slate-800/60 align-top">
                  <td className="py-1 pr-2 text-slate-200">
                    {s.id}
                    {s.write && (
                      <span className="ml-1" title="쓰기 작업">
                        🔒
                      </span>
                    )}
                  </td>
                  <td className="py-1 pr-2 text-slate-400">{s.module}</td>
                  <td className="py-1 pr-2 text-slate-400">
                    {editing === s.id ? (
                      <textarea
                        value={draft}
                        onChange={(e) => setDraft(e.target.value)}
                        rows={4}
                        className="mono w-full text-[10px]"
                      />
                    ) : (
                      Object.entries(s.params)
                        .map(([k, v]) => `${k}=${v}`)
                        .join("&")
                    )}
                  </td>
                  <td className="py-1 pr-2 text-slate-500">{s.families.join(",")}</td>
                  <td className="py-1 pr-2 text-slate-500">{s.docRef}</td>
                  <td className="py-1">
                    {editing === s.id ? (
                      <div className="flex gap-1">
                        <Btn
                          tone="primary"
                          onClick={() =>
                            void run("spec", async () => {
                              const params = Object.fromEntries(new URLSearchParams(draft));
                              await put(`/spec/${s.id}`, { params });
                              const r = await get<{ endpoints: CgiEndpointSpec[] }>("/spec");
                              setSpecs(r.endpoints);
                              setEditing(undefined);
                              notify("ok", `${s.id} 스펙을 수정했습니다`);
                            })
                          }
                        >
                          저장
                        </Btn>
                        <Btn tone="ghost" onClick={() => setEditing(undefined)}>
                          취소
                        </Btn>
                      </div>
                    ) : (
                      <div className="flex gap-1">
                        <Btn
                          tone="ghost"
                          onClick={() => {
                            setEditing(s.id);
                            setDraft(
                              Object.entries(s.params)
                                .map(([k, v]) => `${k}=${v}`)
                                .join("&"),
                            );
                          }}
                        >
                          편집
                        </Btn>
                        <Btn
                          onClick={() =>
                            void run("specrun", async () => {
                              const r = await post<{ tx: CgiTransaction }>(`/spec/${s.id}/run`, {});
                              notify(
                                r.tx.ok ? "ok" : "err",
                                r.tx.ok ? `${s.id} 성공` : `${s.id} 실패: ${r.tx.error ?? r.tx.response?.status}`,
                              );
                            })
                          }
                        >
                          실행
                        </Btn>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <RawBlock
          text={specs.length ? JSON.stringify(specs, null, 2) : undefined}
          label="스펙 전체 JSON"
        />
      </Panel>
    </div>
  );
}
