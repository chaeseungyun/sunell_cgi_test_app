/**
 * 연결 탭 — 출장에서 가장 먼저 쓰는 화면.
 *
 * 간단 모드: ① 찾기 → ② 아이디/비번 → ③ 연결하고 점검하기. 세 줄로 끝난다.
 * 전문가 모드: 탐색 방식·프로브 조합 결과·세부 접속 필드를 모두 노출한다.
 */

import { useState } from "react";
import type { AuthMode, DiscoveredDevice, ProbeResult } from "@shared/types";
import { post } from "../api";
import { useStore } from "../store/useStore";
import { Badge, Btn, Empty, Field, Panel } from "../components/ui";

const AUTH_LABEL: Record<AuthMode, string> = {
  basic: "Basic (헤더)",
  urlparam: "URL 파라미터",
  digest: "Digest",
  none: "인증 없음",
};

export function ConnectPage() {
  const { target, setTargetLocal, pushTarget, notify, localSubnets, refreshState, mode, setTab, setAutoCheck } =
    useStore();
  const simple = mode === "simple";

  const [devices, setDevices] = useState<DiscoveredDevice[]>([]);
  const [probe, setProbe] = useState<(ProbeResult & { diagnosis: string }) | undefined>();
  const [busy, setBusy] = useState<string | undefined>();
  const [subnet, setSubnet] = useState("");
  const [showAdvanced, setShowAdvanced] = useState(false);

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

  const doOnvif = (): Promise<void> =>
    run("onvif", async () => {
      const r = await post<{ devices: DiscoveredDevice[] }>("/discovery/onvif", { timeoutMs: 4000 });
      setDevices(r.devices);
      notify(r.devices.length ? "ok" : "err", `ONVIF 탐색 결과 ${r.devices.length}대`);
    });

  const doScan = (sn?: string): Promise<void> =>
    run("scan", async () => {
      const use = sn ?? subnet ?? localSubnets[0];
      if (!use) throw new Error("스캔할 대역이 없습니다. 직접 입력하세요 (예: 192.168.1.0/24)");
      const r = await post<{ devices: DiscoveredDevice[] }>("/discovery/scan", { subnet: use });
      setDevices(r.devices);
      notify(r.devices.length ? "ok" : "err", `${use} 스캔 결과 ${r.devices.length}대`);
    });

  /** 간단 모드용 한 방 탐색 — ONVIF 먼저, 없으면 포트 스캔으로 자동 전환. */
  const doAutoFind = (): Promise<void> =>
    run("find", async () => {
      const r = await post<{ devices: DiscoveredDevice[] }>("/discovery/onvif", { timeoutMs: 4000 });
      if (r.devices.length) {
        setDevices(r.devices);
        notify("ok", `${r.devices.length}대를 찾았습니다`);
        return;
      }
      const sn = localSubnets[0];
      if (!sn) throw new Error("이 PC 의 네트워크 대역을 알 수 없습니다. 전문가 모드에서 직접 입력하세요.");
      notify("ok", `자동 응답이 없어 ${sn} 대역을 훑는 중입니다…`);
      const s = await post<{ devices: DiscoveredDevice[] }>("/discovery/scan", { subnet: sn });
      setDevices(s.devices);
      notify(
        s.devices.length ? "ok" : "err",
        s.devices.length
          ? `${s.devices.length}대를 찾았습니다`
          : "찾지 못했습니다. 카메라와 같은 네트워크에 연결돼 있는지 확인하세요.",
      );
    });

  const doProbe = (thenCheck: boolean): Promise<void> =>
    run("probe", async () => {
      await pushTarget();
      const r = await post<ProbeResult & { diagnosis: string }>("/probe", {});
      setProbe(r);
      await refreshState();
      notify(r.winner ? "ok" : "err", r.diagnosis);
      if (r.winner && thenCheck) {
        setAutoCheck(true);
        setTab("check");
      }
    });

  const pick = (d: DiscoveredDevice): void => {
    const port = d.openPorts?.find((p) => p !== 554) ?? 80;
    setTargetLocal({ host: d.address, port });
    notify("ok", `${d.address} 로 설정했습니다`);
  };

  // -------------------------------------------------------------------------
  // 간단 모드
  // -------------------------------------------------------------------------
  if (simple) {
    return (
      <div className="mx-auto max-w-3xl space-y-3">
        <Panel
          title="① 카메라 찾기"
          right={
            <Btn tone="primary" onClick={doAutoFind} busy={busy === "find"}>
              자동으로 찾기
            </Btn>
          }
        >
          {devices.length === 0 ? (
            <Empty>
              카메라와 같은 네트워크(같은 공유기·같은 대역)에 PC 를 연결한 뒤 눌러 주세요.
              <br />
              IP 를 이미 알고 계시면 아래 ②에 바로 입력하셔도 됩니다.
            </Empty>
          ) : (
            <ul className="space-y-1">
              {devices.map((d) => (
                <li
                  key={d.address}
                  className={`flex items-center gap-2 rounded border px-2 py-1.5 ${
                    d.address === target.host ? "border-sky-600 bg-sky-900/20" : "border-slate-700/60"
                  }`}
                >
                  <span className="mono text-[12px] text-slate-200">{d.address}</span>
                  {d.openPorts?.includes(554) && <Badge tone="amber">카메라 가능성 높음</Badge>}
                  {d.hint && <span className="truncate text-[11px] text-slate-400">{d.hint}</span>}
                  <Btn className="ml-auto" tone="primary" onClick={() => pick(d)}>
                    {d.address === target.host ? "선택됨" : "이 카메라"}
                  </Btn>
                </li>
              ))}
            </ul>
          )}
        </Panel>

        <Panel title="② 접속 정보">
          <div className="grid grid-cols-3 gap-2">
            <Field label="IP 주소">
              <input
                value={target.host}
                onChange={(e) => setTargetLocal({ host: e.target.value })}
                className="mono text-[12px]"
              />
            </Field>
            <Field label="아이디">
              <input
                value={target.username}
                onChange={(e) => setTargetLocal({ username: e.target.value })}
                className="mono text-[12px]"
              />
            </Field>
            <Field label="비밀번호">
              <input
                type="password"
                value={target.password}
                onChange={(e) => setTargetLocal({ password: e.target.value })}
                className="mono text-[12px]"
              />
            </Field>
          </div>

          <button
            type="button"
            onClick={() => setShowAdvanced((v) => !v)}
            className="mt-2 text-[11px] text-slate-400 hover:text-slate-200"
          >
            {showAdvanced ? "▾" : "▸"} 고급 설정 (포트 · 채널 · 경로)
          </button>

          {showAdvanced && (
            <div className="mt-2 grid grid-cols-2 gap-2 rounded border border-slate-700/60 p-2 lg:grid-cols-4">
              <Field label="HTTP 포트">
                <input
                  type="number"
                  value={target.port}
                  onChange={(e) => setTargetLocal({ port: Number(e.target.value) })}
                  className="mono text-[12px]"
                />
              </Field>
              <Field label="채널 (cameraID)" hint="1부터">
                <input
                  type="number"
                  value={target.cameraID}
                  onChange={(e) => setTargetLocal({ cameraID: Number(e.target.value) })}
                  className="mono text-[12px]"
                />
              </Field>
              <Field label="스트림 (streamID)">
                <input
                  type="number"
                  value={target.streamID}
                  onChange={(e) => setTargetLocal({ streamID: Number(e.target.value) })}
                  className="mono text-[12px]"
                />
              </Field>
              <Field label="경로">
                <input
                  value={target.basePath}
                  onChange={(e) => setTargetLocal({ basePath: e.target.value })}
                  className="mono text-[12px]"
                />
              </Field>
            </div>
          )}
        </Panel>

        <Panel title="③ 연결">
          <div className="flex items-center gap-3">
            <Btn tone="primary" busy={busy === "probe"} onClick={() => void doProbe(true)}>
              연결하고 점검하기
            </Btn>
            <Btn onClick={() => void doProbe(false)} busy={busy === "probe"}>
              연결만 확인
            </Btn>
            <p className="text-[11px] text-slate-500">
              접속 경로와 인증 방식은 자동으로 찾습니다. 따로 고르실 필요 없습니다.
            </p>
          </div>

          {probe && (
            <div
              className={`mt-2 rounded border px-2 py-1.5 text-[12px] ${
                probe.winner
                  ? "border-emerald-700 bg-emerald-900/40 text-emerald-200"
                  : "border-amber-700 bg-amber-900/30 text-amber-200"
              }`}
            >
              {probe.diagnosis}
              {!probe.winner && (
                <div className="mt-1 text-[11px] text-amber-300/80">
                  해결이 안 되면 우측 상단에서 <b>전문가</b> 모드로 바꿔 시도 내역을 확인하세요.
                </div>
              )}
            </div>
          )}
        </Panel>
      </div>
    );
  }

  // -------------------------------------------------------------------------
  // 전문가 모드
  // -------------------------------------------------------------------------
  return (
    <div className="grid gap-3 xl:grid-cols-[1fr_1.3fr]">
      <Panel
        title="1. 장비 탐색"
        right={
          <div className="flex gap-1">
            <Btn onClick={doOnvif} busy={busy === "onvif"} tone="ghost">
              ONVIF 탐색
            </Btn>
            <Btn onClick={() => void doScan()} busy={busy === "scan"} tone="ghost">
              포트 스캔
            </Btn>
          </div>
        }
      >
        <div className="mb-2 flex items-end gap-2">
          <Field label="스캔 대역" hint="비우면 이 PC 대역을 사용합니다">
            <input
              value={subnet}
              onChange={(e) => setSubnet(e.target.value)}
              placeholder={localSubnets[0] ?? "192.168.1.0/24"}
              className="mono w-56 text-[12px]"
            />
          </Field>
          {localSubnets.map((s) => (
            <Btn key={s} tone="ghost" onClick={() => setSubnet(s)}>
              {s}
            </Btn>
          ))}
        </div>

        {devices.length === 0 ? (
          <Empty>아직 탐색 결과가 없습니다. ONVIF 가 막힌 망이면 포트 스캔을 쓰세요.</Empty>
        ) : (
          <ul className="max-h-64 space-y-1 overflow-y-auto">
            {devices.map((d) => (
              <li
                key={d.address}
                className="flex items-center gap-2 rounded border border-slate-700/60 px-2 py-1.5"
              >
                <span className="mono text-[12px] text-slate-200">{d.address}</span>
                <Badge tone={d.source === "onvif" ? "violet" : "slate"}>{d.source}</Badge>
                {d.openPorts?.map((p) => (
                  <Badge key={p} tone={p === 554 ? "amber" : "sky"}>
                    {p}
                  </Badge>
                ))}
                {d.hint && <span className="truncate text-[11px] text-slate-400">{d.hint}</span>}
                <Btn className="ml-auto" tone="primary" onClick={() => pick(d)}>
                  대상 지정
                </Btn>
              </li>
            ))}
          </ul>
        )}
      </Panel>

      <Panel
        title="2. 접속 정보"
        right={
          <Btn tone="primary" onClick={() => void doProbe(false)} busy={busy === "probe"}>
            프로브 실행 (경로 × 인증 자동 탐색)
          </Btn>
        }
      >
        <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
          <Field label="IP / 호스트">
            <input
              value={target.host}
              onChange={(e) => setTargetLocal({ host: e.target.value })}
              className="mono text-[12px]"
            />
          </Field>
          <Field label="HTTP 포트">
            <input
              type="number"
              value={target.port}
              onChange={(e) => setTargetLocal({ port: Number(e.target.value) })}
              className="mono text-[12px]"
            />
          </Field>
          <Field label="아이디">
            <input
              value={target.username}
              onChange={(e) => setTargetLocal({ username: e.target.value })}
              className="mono text-[12px]"
            />
          </Field>
          <Field label="비밀번호">
            <input
              type="password"
              value={target.password}
              onChange={(e) => setTargetLocal({ password: e.target.value })}
              className="mono text-[12px]"
            />
          </Field>

          <Field label="cameraID" hint="문서 기준 1부터">
            <input
              type="number"
              value={target.cameraID}
              onChange={(e) => setTargetLocal({ cameraID: Number(e.target.value) })}
              className="mono text-[12px]"
            />
          </Field>
          <Field label="streamID">
            <input
              type="number"
              value={target.streamID}
              onChange={(e) => setTargetLocal({ streamID: Number(e.target.value) })}
              className="mono text-[12px]"
            />
          </Field>
          <Field label="베이스 경로">
            <input
              value={target.basePath}
              onChange={(e) => setTargetLocal({ basePath: e.target.value })}
              className="mono text-[12px]"
            />
          </Field>
          <Field label="타임아웃 (ms)">
            <input
              type="number"
              value={target.timeoutMs}
              onChange={(e) => setTargetLocal({ timeoutMs: Number(e.target.value) })}
              className="mono text-[12px]"
            />
          </Field>

          <Field label="인증 방식" hint="프로브가 성공하면 자동으로 채워집니다">
            <select
              value={target.authMode}
              onChange={(e) => setTargetLocal({ authMode: e.target.value as AuthMode })}
              className="text-[12px]"
            >
              {(Object.keys(AUTH_LABEL) as AuthMode[]).map((m) => (
                <option key={m} value={m}>
                  {AUTH_LABEL[m]}
                </option>
              ))}
            </select>
          </Field>

          <div className="col-span-2 flex items-end gap-2 lg:col-span-3">
            <Btn
              onClick={() =>
                void run("save", async () => {
                  await pushTarget();
                  notify("ok", "접속 정보를 저장했습니다");
                })
              }
              busy={busy === "save"}
            >
              설정만 저장
            </Btn>
            <Btn
              tone="ghost"
              onClick={() =>
                setTargetLocal({ host: "127.0.0.1", port: 8080, username: "admin", password: "admin" })
              }
              title="목 카메라 기본값"
            >
              목 카메라로 채우기
            </Btn>
          </div>
        </div>

        {probe && (
          <div className="mt-4">
            <div
              className={`mb-2 rounded border px-2 py-1.5 text-[12px] ${
                probe.winner
                  ? "border-emerald-700 bg-emerald-900/40 text-emerald-200"
                  : "border-amber-700 bg-amber-900/30 text-amber-200"
              }`}
            >
              {probe.diagnosis}
            </div>

            <table className="w-full text-[11px]">
              <thead className="text-slate-400">
                <tr className="border-b border-slate-700">
                  <th className="py-1 text-left">경로</th>
                  <th className="py-1 text-left">인증</th>
                  <th className="py-1 text-left">HTTP</th>
                  <th className="py-1 text-left">소요</th>
                  <th className="py-1 text-left">응답 미리보기</th>
                </tr>
              </thead>
              <tbody className="mono">
                {probe.attempts.map((a, i) => (
                  <tr
                    key={`${a.basePath}-${a.authMode}-${i}`}
                    className={`border-b border-slate-800/60 ${a.success ? "bg-emerald-900/20" : ""}`}
                  >
                    <td className="py-1 pr-2 text-slate-300">{a.basePath}</td>
                    <td className="py-1 pr-2 text-slate-300">{a.authMode}</td>
                    <td className="py-1 pr-2">
                      <Badge tone={a.success ? "green" : a.status === 401 ? "amber" : "slate"}>
                        {a.status ?? "—"}
                      </Badge>
                    </td>
                    <td className="py-1 pr-2 text-slate-400">{a.durationMs}ms</td>
                    <td className="max-w-md truncate py-1 text-slate-400" title={a.preview}>
                      {a.preview.replace(/\s+/g, " ").slice(0, 120)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </div>
  );
}
