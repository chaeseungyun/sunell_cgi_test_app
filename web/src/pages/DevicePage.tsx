/**
 * 장비 탭 — 무엇을 지원하는 장비인지 확인한다.
 *
 * 특히 MJPEG 지원 여부가 중요하다. 스트리밍 방식 선택이 여기서 갈린다.
 */

import { useEffect, useState } from "react";
import type { CgiTransaction, ParsedKv, PtzCapability, StreamInfo } from "@shared/types";
import { get, post } from "../api";
import { useStore } from "../store/useStore";
import { Badge, Btn, Empty, KvTable, Panel, RawBlock } from "../components/ui";

interface Snapshot {
  deviceInfo?: ParsedKv;
  ptzCap?: PtzCapability;
  protocolInfo?: ParsedKv;
  streams: StreamInfo[];
  transactions: CgiTransaction[];
  failures: { id: string; reason: string }[];
}

export function DevicePage() {
  const { notify, writeEnabled, family, target, setTargetLocal } = useStore();
  const [snap, setSnap] = useState<Snapshot | undefined>();
  const [busy, setBusy] = useState<string | undefined>();

  // 서버의 자동 선택 규칙과 같은 기준 — MJPEG 로 설정된 슬롯 중 가장 낮은 번호.
  const autoMjpegID = snap?.streams
    .filter((s) => s.mjpegReady)
    .map((s) => s.streamID)
    .sort((a, b) => a - b)[0];
  const mjpegTargetID = target.mjpegStreamID ?? autoMjpegID;

  /** MJPEG 대상 수동 지정. null 을 보내면 자동 선택으로 되돌아간다. */
  const setMjpegTarget = async (value: string): Promise<void> => {
    const id = value === "" ? undefined : Number(value);
    setTargetLocal({ mjpegStreamID: id });
    try {
      await post("/target", { mjpegStreamID: id ?? null });
      notify("ok", id === undefined ? "MJPEG 대상을 자동 선택으로 되돌렸습니다" : `MJPEG 대상을 streamID ${id} 로 고정했습니다`);
    } catch (e) {
      notify("err", e instanceof Error ? e.message : String(e));
    }
  };

  const load = async (): Promise<void> => {
    setBusy("load");
    try {
      setSnap(await get<Snapshot>("/device"));
    } catch (e) {
      notify("err", e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(undefined);
    }
  };

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const switchEncoder = async (type: number): Promise<void> => {
    setBusy("encoder");
    try {
      const r = await post<{ tx: CgiTransaction }>("/device/encoder", { videoEncoderType: type });
      notify(r.tx.ok ? "ok" : "err", r.tx.ok ? `streamID ${target.streamID} 인코더를 ${type} 로 변경했습니다` : `변경 실패: ${r.tx.error ?? "장비 거부"}`);
      await load();
    } catch (e) {
      notify("err", e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(undefined);
    }
  };

  const restore = async (): Promise<void> => {
    setBusy("restore");
    try {
      const r = await post<{ restored: boolean }>("/device/encoder/restore");
      notify(r.restored ? "ok" : "err", r.restored ? "원래 인코더 설정으로 되돌렸습니다" : "되돌릴 백업이 없습니다");
      await load();
    } catch (e) {
      notify("err", e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(undefined);
    }
  };

  return (
    <div className="grid gap-3 xl:grid-cols-2">
      <Panel
        title="장비 정보"
        right={
          <div className="flex items-center gap-2">
            {family && <Badge tone="violet">{family}</Badge>}
            <Btn onClick={() => void load()} busy={busy === "load"} tone="ghost">
              다시 조회
            </Btn>
          </div>
        }
      >
        {snap?.deviceInfo ? (
          <>
            <KvTable data={snap.deviceInfo.values} />
            <RawBlock text={snap.transactions.find((t) => t.label === "장비 정보")?.response?.bodyRaw} />
          </>
        ) : (
          <Empty>장비 정보를 읽지 못했습니다. 연결 탭에서 프로브를 먼저 실행하세요.</Empty>
        )}
      </Panel>

      <Panel title="PTZ 능력">
        {snap?.ptzCap ? (
          <div className="space-y-2">
            <div className="flex flex-wrap gap-2">
              <Badge tone="sky">프리셋 최대 {snap.ptzCap.presetMaxNum ?? "?"}</Badge>
              <Badge tone="sky">투어 {snap.ptzCap.tourMaxNum ?? "?"}</Badge>
              <Badge tone="sky">투어 프리셋 {snap.ptzCap.tourPresetMaxNum ?? "?"}</Badge>
              <Badge tone="sky">스캔 {snap.ptzCap.scanMaxNum ?? "?"}</Badge>
            </div>
            <KvTable data={snap.ptzCap.raw.values} />
          </div>
        ) : (
          <Empty>PTZ 능력 조회 실패 — PTZ 미탑재이거나 엔드포인트가 다를 수 있습니다.</Empty>
        )}
      </Panel>

      <Panel
        title="스트림 설정"
        right={
          <div className="flex gap-1">
            <Btn
              tone="warn"
              disabled={!writeEnabled}
              busy={busy === "encoder"}
              onClick={() => void switchEncoder(2)}
              title={writeEnabled ? "현재 streamID 를 MJPEG(2) 로 바꿉니다" : "쓰기 모드를 먼저 켜세요"}
            >
              MJPEG(2) 로 전환
            </Btn>
            <Btn
              tone="ghost"
              disabled={!writeEnabled}
              busy={busy === "restore"}
              onClick={() => void restore()}
            >
              원복
            </Btn>
          </div>
        }
      >
        {snap?.streams.length ? (
          <>
            <table className="w-full text-[11px]">
              <thead className="text-slate-400">
                <tr className="border-b border-slate-700">
                  <th className="py-1 text-left">streamID</th>
                  <th className="py-1 text-left">현재 인코더</th>
                  <th className="py-1 text-left">현재 해상도</th>
                  <th className="py-1 text-left">낼 수 있는 인코더</th>
                  <th className="py-1 text-left">MJPEG 직결</th>
                </tr>
              </thead>
              <tbody className="mono">
                {snap.streams.map((s) => (
                  <tr
                    key={s.streamID}
                    className={`border-b border-slate-800/60 ${s.streamID === target.streamID ? "bg-sky-900/20" : ""}`}
                  >
                    <td className="py-1 text-slate-200">
                      {s.streamID}
                      {s.streamID === target.streamID && (
                        <span className="ml-1 text-sky-400">◀ 현재</span>
                      )}
                    </td>
                    <td className="py-1 text-slate-300">{s.videoEncoderName ?? "?"}</td>
                    <td className="py-1 text-slate-300">{s.resolution ?? "?"}</td>
                    <td className="py-1 text-slate-500">{s.capableEncoderNames || "—"}</td>
                    <td className="py-1">
                      {/* 지금 되는가(green) / 전환하면 되는가(amber) / 아예 안 되는가(slate) */}
                      <Badge
                        tone={s.mjpegReady ? "green" : s.mjpegCapable ? "amber" : "slate"}
                      >
                        {s.mjpegReady ? "지금 가능" : s.mjpegCapable ? "전환 필요" : "불가"}
                      </Badge>
                      {s.streamID === mjpegTargetID && (
                        <span className="ml-1 text-emerald-400">
                          ◀ MJPEG 대상{target.mjpegStreamID !== undefined ? " (수동)" : ""}
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="mt-2 flex flex-wrap items-center gap-2 border-t border-slate-800 pt-2">
              <label className="flex items-center gap-1 text-[11px] text-slate-400">
                MJPEG 대상
                <select
                  value={target.mjpegStreamID ?? ""}
                  onChange={(e) => void setMjpegTarget(e.target.value)}
                  className="text-[11px]"
                  title="MJPEG 직결에만 쓰는 대상입니다. 스냅샷·RTSP 는 현재 streamID 를 그대로 씁니다."
                >
                  <option value="">
                    자동{autoMjpegID !== undefined ? ` — streamID ${autoMjpegID}` : " — 후보 없음"}
                  </option>
                  {snap.streams.map((s) => (
                    <option key={s.streamID} value={s.streamID}>
                      streamID {s.streamID}
                      {s.mjpegReady ? " (MJPEG)" : ` (${s.videoEncoderName ?? "?"})`}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <p className="mt-2 text-[10px] leading-relaxed text-slate-500">
              MJPEG 직결은 <span className="text-emerald-300">지금 가능</span> 인 스트림을 자동으로
              골라 씁니다. 스냅샷·RTSP 는 인코더 제약이 없어 현재 streamID 를 그대로 씁니다
              (문서 2.3 / 2.1.1).
              <br />
              <span className="text-amber-300">전환 필요</span> = MJPEG 를 낼 수는 있지만 지금은 다른
              인코더입니다. 위 &quot;MJPEG(2) 로 전환&quot; 버튼으로 바꿀 수 있습니다 (쓰기 모드 필요).
            </p>
          </>
        ) : (
          <Empty>스트림 능력을 읽지 못했습니다 (lite 계열은 streamAbility 미지원).</Empty>
        )}

        {!writeEnabled && (
          <p className="mt-2 text-[11px] text-slate-500">
            인코더를 바꾸려면 우측 상단의 쓰기 모드를 켜세요. 변경 전 현재 설정이 자동 백업되고
            원복 버튼으로 되돌릴 수 있습니다.
          </p>
        )}
      </Panel>

      <Panel title="프로토콜 정보">
        {snap?.protocolInfo ? (
          <>
            <KvTable data={snap.protocolInfo.values} />
            {snap.protocolInfo.values.rtspRule && (
              <p className="mt-2 text-[11px] text-slate-400">
                RTSP 규칙을 확인했습니다. 스트리밍 탭의 RTSP 브릿지가 이 규칙으로 주소를 만듭니다.
              </p>
            )}
          </>
        ) : (
          <Empty>protocolInfo 미지원 — RTSP 주소는 문서 기본 규칙으로 조립합니다.</Empty>
        )}
      </Panel>

      {snap && snap.failures.length > 0 && (
        <Panel title="조회 실패 항목" className="xl:col-span-2">
          <ul className="space-y-1">
            {snap.failures.map((f) => (
              <li key={f.id} className="mono flex gap-2 text-[11px]">
                <Badge tone="amber">{f.id}</Badge>
                <span className="text-slate-400">{f.reason}</span>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-[11px] text-slate-500">
            제품군이 지원하지 않는 기능일 수 있습니다. 실패해도 나머지 기능은 정상 동작합니다.
          </p>
        </Panel>
      )}
    </div>
  );
}
