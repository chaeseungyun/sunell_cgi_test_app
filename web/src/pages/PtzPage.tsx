/**
 * PTZ·프리셋 탭.
 *
 * 핵심은 "OK 응답 ≠ 실제 동작"을 잡아내는 것이다.
 * 프리셋 이동은 getPosition 전후 비교로 실제 이동을 검증하고,
 * 방향 버튼은 누르는 동안만 rotate, 떼면 stop 을 보낸다.
 */

import { useCallback, useEffect, useState } from "react";
import type { CgiTransaction, Preset, PtzPosition } from "@shared/types";
import { get, post } from "../api";
import { useStore } from "../store/useStore";
import { Badge, Btn, Empty, Panel, RawBlock } from "../components/ui";

interface InvokeResult {
  before?: PtzPosition;
  after?: PtzPosition;
  moved?: boolean;
  verdict: "moved" | "no-movement" | "unverifiable" | "failed";
  detail: string;
}

const VERDICT_TONE = {
  moved: "green",
  "no-movement": "amber",
  unverifiable: "sky",
  failed: "red",
} as const;

export function PtzPage() {
  const { notify, writeEnabled, mode } = useStore();
  const simple = mode === "simple";

  const [presets, setPresets] = useState<Preset[]>([]);
  const [presetTx, setPresetTx] = useState<CgiTransaction | undefined>();
  const [parsedButEmpty, setParsedButEmpty] = useState(false);
  const [invoked, setInvoked] = useState<Record<number, InvokeResult>>({});

  const [position, setPosition] = useState<PtzPosition | undefined>();
  const [posSupported, setPosSupported] = useState(true);
  const [speed, setSpeed] = useState(30);
  const [busy, setBusy] = useState<string | undefined>();

  const [abs, setAbs] = useState({ pan: 0, tilt: 0, zoom: 1 });
  const [newPreset, setNewPreset] = useState({ id: 5, name: "TEST" });
  const [preview, setPreview] = useState(false);
  // 좌표 폴링으로 매초 리렌더되므로 src 에 Date.now() 를 인라인으로 쓰면
  // 스트림이 계속 끊겼다 붙는다. 켜는 순간에만 증가시킨다.
  const [previewNonce, setPreviewNonce] = useState(0);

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

  const loadPresets = useCallback(async () => {
    const r = await get<{ presets: Preset[]; tx: CgiTransaction; parsedButEmpty: boolean }>("/presets");
    setPresets(r.presets);
    setPresetTx(r.tx);
    setParsedButEmpty(r.parsedButEmpty);
  }, []);

  const pollPosition = useCallback(async () => {
    try {
      const r = await get<{ position?: PtzPosition; tx: CgiTransaction }>("/ptz/position");
      setPosition(r.position);
      setPosSupported(!!r.position || r.tx.ok);
    } catch {
      setPosSupported(false);
    }
  }, []);

  useEffect(() => {
    void loadPresets().catch(() => undefined);
    void pollPosition();
    const id = window.setInterval(() => void pollPosition(), 1000);
    return () => window.clearInterval(id);
  }, [loadPresets, pollPosition]);

  // --- 연속 이동: 누르는 동안만 ---
  const startMove = (pan: number, tilt: number): void => {
    void post("/ptz/rotate", { pan: pan * speed, tilt: tilt * speed }).catch((e) =>
      notify("err", e instanceof Error ? e.message : String(e)),
    );
  };
  const endMove = (): void => {
    void post("/ptz/stop").catch(() => undefined);
  };

  const invoke = (id: number): Promise<void> =>
    run(`invoke-${id}`, async () => {
      const r = await post<InvokeResult>("/presets/invoke", { presetID: id, verify: posSupported });
      setInvoked((prev) => ({ ...prev, [id]: r }));
      notify(r.verdict === "moved" ? "ok" : r.verdict === "failed" ? "err" : "ok", r.detail);
    });

  const dirBtn = (label: string, pan: number, tilt: number) => (
    <Btn
      className="h-10"
      onPointerDown={() => startMove(pan, tilt)}
      onPointerUp={endMove}
      onPointerLeave={endMove}
      title="누르는 동안 이동, 떼면 정지"
    >
      {label}
    </Btn>
  );

  return (
    <div className="grid gap-3 xl:grid-cols-[420px_1fr]">
      {/* ---------------- 조작 ---------------- */}
      <div className="space-y-3">
        <Panel
          title="PTZ 조작"
          right={
            <span className="mono text-[11px] text-slate-400">
              {position
                ? `pan ${position.pan.toFixed(1)} · tilt ${position.tilt.toFixed(1)} · zoom ${position.zoom.toFixed(1)}`
                : posSupported
                  ? "좌표 읽는 중…"
                  : "좌표 미지원"}
            </span>
          }
        >
          <div className="grid grid-cols-3 gap-1.5">
            {dirBtn("↖", -1, 1)}
            {dirBtn("↑", 0, 1)}
            {dirBtn("↗", 1, 1)}
            {dirBtn("←", -1, 0)}
            <Btn className="h-10" tone="danger" onClick={endMove}>
              정지
            </Btn>
            {dirBtn("→", 1, 0)}
            {dirBtn("↙", -1, -1)}
            {dirBtn("↓", 0, -1)}
            {dirBtn("↘", 1, -1)}
          </div>

          <div className="mt-3">
            <div className="flex items-center justify-between text-[11px] text-slate-400">
              <span>속도</span>
              <span className="mono">{speed} / 63</span>
            </div>
            <input
              type="range"
              min={1}
              max={63}
              value={speed}
              onChange={(e) => setSpeed(Number(e.target.value))}
              className="w-full"
            />
            <p className="text-[10px] text-slate-500">
              {simple
                ? "방향 버튼은 누르고 있는 동안 움직이고, 떼면 멈춥니다."
                : "문서상 pan/tilt 는 각도가 아니라 속도(-63~63)입니다. 부호가 방향입니다."}
            </p>
          </div>

          <div className="mt-3 grid grid-cols-3 gap-1.5">
            <Btn onPointerDown={() => void post("/ptz/zoom", { direction: 1 })} onPointerUp={endMove}>
              줌 +
            </Btn>
            <Btn onPointerDown={() => void post("/ptz/zoom", { direction: -1 })} onPointerUp={endMove}>
              줌 −
            </Btn>
            <Btn onClick={() => void post("/ptz/action", { action: "runAutoFocus" })}>오토포커스</Btn>
            <Btn onPointerDown={() => void post("/ptz/action", { action: "focusFar" })} onPointerUp={endMove}>
              포커스 원
            </Btn>
            <Btn onPointerDown={() => void post("/ptz/action", { action: "focusNear" })} onPointerUp={endMove}>
              포커스 근
            </Btn>
            <Btn onClick={() => void post("/ptz/action", { action: "goHome" })}>홈 이동</Btn>
            <Btn onClick={() => void post("/ptz/action", { action: "irisIncrease" })}>조리개 +</Btn>
            <Btn onClick={() => void post("/ptz/action", { action: "irisDecrease" })}>조리개 −</Btn>
            {!simple && (
              <Btn
                tone="warn"
                disabled={!writeEnabled}
                onClick={() => void post("/ptz/set-home")}
                title={writeEnabled ? "현재 위치를 홈으로 지정" : "쓰기 모드 필요"}
              >
                홈 지정
              </Btn>
            )}
          </div>
        </Panel>

        {/* 절대 좌표 입력은 숫자를 직접 다뤄야 해서 간단 모드에서는 감춘다 */}
        {!simple && (
        <Panel title="절대 좌표 이동">
          {posSupported ? (
            <div className="flex items-end gap-2">
              {(["pan", "tilt", "zoom"] as const).map((k) => (
                <label key={k} className="flex flex-1 flex-col gap-1">
                  <span className="text-[11px] uppercase text-slate-400">{k}</span>
                  <input
                    type="number"
                    step="0.1"
                    value={abs[k]}
                    onChange={(e) => setAbs((p) => ({ ...p, [k]: Number(e.target.value) }))}
                    className="mono w-full text-[12px]"
                  />
                </label>
              ))}
              <Btn
                tone="primary"
                busy={busy === "abs"}
                onClick={() =>
                  void run("abs", async () => {
                    await post("/ptz/position", abs);
                    notify("ok", "setPosition 전송");
                  })
                }
              >
                이동
              </Btn>
              <Btn tone="ghost" onClick={() => position && setAbs(position)} title="현재 좌표 복사">
                현재값
              </Btn>
            </div>
          ) : (
            <Empty>이 장비는 getPosition/setPosition 을 지원하지 않습니다 (lite/NVR 계열).</Empty>
          )}
        </Panel>
        )}

        <Panel
          title="미리보기"
          right={
            <Btn
              tone="ghost"
              onClick={() =>
                setPreview((v) => {
                  if (!v) setPreviewNonce((n) => n + 1);
                  return !v;
                })
              }
            >
              {preview ? "끄기" : "켜기"}
            </Btn>
          }
        >
          <div className="flex aspect-video items-center justify-center overflow-hidden rounded bg-black">
            {preview ? (
              <img src={`/proxy/mjpeg?t=${previewNonce}`} alt="미리보기" className="h-full w-full object-contain" />
            ) : (
              <span className="text-[11px] text-slate-600">
                조작하면서 화면을 보려면 켜세요 (MJPEG 필요)
              </span>
            )}
          </div>
        </Panel>
      </div>

      {/* ---------------- 프리셋 ---------------- */}
      <div className="space-y-3">
        <Panel
          title="프리셋"
          right={
            <div className="flex items-center gap-2">
              <Badge tone="slate">{presets.length}개</Badge>
              <Btn tone="ghost" busy={busy === "list"} onClick={() => void run("list", loadPresets)}>
                목록 새로고침
              </Btn>
            </div>
          }
        >
          {parsedButEmpty && (
            <p className="mb-2 rounded border border-amber-700 bg-amber-900/30 px-2 py-1 text-[11px] text-amber-200">
              응답은 정상인데 프리셋이 0개입니다. 아래 raw 응답을 확인하세요 — 루프 마커 형식이
              문서와 다를 수 있습니다.
            </p>
          )}

          {presets.length === 0 ? (
            <Empty>등록된 프리셋이 없습니다.</Empty>
          ) : (
            <ul className="space-y-1">
              {presets.map((p) => {
                const r = invoked[p.presetID];
                return (
                  <li key={p.presetID} className="rounded border border-slate-700/60">
                    <div className="flex items-center gap-2 px-2 py-1.5">
                      <span className="mono w-10 text-[12px] text-sky-300">#{p.presetID}</span>
                      <span className="flex-1 truncate text-[12px] text-slate-200">
                        {p.presetName || "(이름 없음)"}
                      </span>
                      {r && <Badge tone={VERDICT_TONE[r.verdict]}>{r.verdict}</Badge>}
                      <Btn
                        tone="primary"
                        busy={busy === `invoke-${p.presetID}`}
                        onClick={() => void invoke(p.presetID)}
                      >
                        이동 + 검증
                      </Btn>
                      {!simple && (
                        <Btn
                          tone="danger"
                          disabled={!writeEnabled}
                          onClick={() =>
                            void run(`del-${p.presetID}`, async () => {
                              await post("/presets/delete", { presetID: p.presetID });
                              await loadPresets();
                              notify("ok", `프리셋 ${p.presetID} 삭제`);
                            })
                          }
                        >
                          삭제
                        </Btn>
                      )}
                    </div>
                    {r && (
                      <p className="mono border-t border-slate-800 px-2 py-1 text-[10px] text-slate-400">
                        {r.detail}
                      </p>
                    )}
                  </li>
                );
              })}
            </ul>
          )}

          {!simple && <RawBlock text={presetTx?.response?.bodyRaw} label="listPreset raw 응답" />}
        </Panel>

        {/* 프리셋 등록은 남의 장비 설정을 바꾸는 일이라 전문가 모드에서만 연다 */}
        {!simple && (
        <Panel title="프리셋 등록">
          {writeEnabled ? (
            <div className="flex items-end gap-2">
              <label className="flex flex-col gap-1">
                <span className="text-[11px] uppercase text-slate-400">번호</span>
                <input
                  type="number"
                  value={newPreset.id}
                  onChange={(e) => setNewPreset((p) => ({ ...p, id: Number(e.target.value) }))}
                  className="mono w-24 text-[12px]"
                />
              </label>
              <label className="flex flex-1 flex-col gap-1">
                <span className="text-[11px] uppercase text-slate-400">이름</span>
                <input
                  value={newPreset.name}
                  onChange={(e) => setNewPreset((p) => ({ ...p, name: e.target.value }))}
                  className="mono w-full text-[12px]"
                />
              </label>
              <Btn
                tone="warn"
                busy={busy === "add"}
                onClick={() =>
                  void run("add", async () => {
                    await post("/presets/add", {
                      presetID: newPreset.id,
                      presetName: newPreset.name,
                    });
                    await loadPresets();
                    notify("ok", `현재 위치를 프리셋 ${newPreset.id} 로 등록했습니다`);
                  })
                }
              >
                현재 위치로 등록
              </Btn>
            </div>
          ) : (
            <Empty>
              프리셋을 등록·삭제하려면 우측 상단의 쓰기 모드를 켜세요. 남의 장비 설정을 바꾸게 되니
              주의하세요.
            </Empty>
          )}
        </Panel>
        )}
      </div>
    </div>
  );
}
