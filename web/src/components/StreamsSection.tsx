/**
 * 스트리밍 4방식 비교.
 *
 * 출장에서 알아야 할 것은 "어느 방식이 되는가" 하나다.
 * 되는 것과 안 되는 것, 안 되는 이유를 나란히 보여 준다.
 *
 * simple 모드에서는 개별 제어(스냅샷 1장/반복, H.264 단독 확인)를 감추고
 * "영상 확인" 버튼 하나로 정리한다.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import type { StreamMethod, StreamMethodStatus } from "@shared/types";
import { post, get } from "../api";
import { useStore } from "../store/useStore";
import { Badge, Btn, Panel } from "./ui";

const LABELS: Record<StreamMethod, { title: string; short: string; note: string }> = {
  snapshot: {
    title: "① 스냅샷",
    short: "사진 1장",
    note: "image.cgi — 단발 JPEG. 가장 단순해 제일 먼저 확인.",
  },
  mjpeg: {
    title: "② MJPEG 직결",
    short: "MJPEG 영상",
    note: "video.cgi&mjpegplay=1 — FFmpeg 불필요. MJPEG 로 설정된 스트림을 자동으로 찾음.",
  },
  rtsp: {
    title: "③ RTSP → FFmpeg",
    short: "RTSP 영상",
    note: "video.cgi?type=RTSP 로 주소를 받아 FFmpeg 로 변환.",
  },
  "http-h264": {
    title: "④ HTTP H.264",
    short: "HTTP 영상",
    note: "video.cgi?type=HTTP — 수신 여부만 확인 (디코딩 안 함).",
  },
};

function StateBadge({ s }: { s?: StreamMethodStatus }) {
  if (!s || s.state === "idle") return <Badge tone="slate">대기</Badge>;
  if (s.state === "testing") return <Badge tone="sky">확인 중…</Badge>;
  if (s.state === "live") return <Badge tone="green">수신 중</Badge>;
  if (s.state === "ok") return <Badge tone="green">성공</Badge>;
  return <Badge tone="red">실패</Badge>;
}

/**
 * 영상 표시 영역.
 *
 * 검은 화면만 두면 "고장난 건지 기다리는 건지" 알 수 없다.
 * 연결 중에는 그렇다고 말해 주고, 꺼져 있을 때는 오류가 아니라 안내로 읽히게 한다.
 */
function VideoBox({
  on,
  src,
  alt,
  status,
  idleHint,
  onError,
}: {
  on: boolean;
  src: string;
  alt: string;
  status?: StreamMethodStatus;
  idleHint: string;
  onError?: () => void;
}) {
  const connecting = on && !status?.framesReceived && status?.state !== "failed";
  return (
    <div className="relative flex aspect-video items-center justify-center overflow-hidden rounded bg-black">
      {on ? (
        <>
          <img src={src} alt={alt} className="h-full w-full object-contain" onError={onError} />
          {connecting && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-1 bg-black/70">
              <span className="text-[12px] text-sky-300">연결 중…</span>
              <span className="text-[10px] text-slate-500">첫 화면까지 몇 초 걸릴 수 있습니다</span>
            </div>
          )}
        </>
      ) : (
        <span className="whitespace-pre-line px-4 text-center text-[11px] leading-relaxed text-slate-500">
          {idleHint}
        </span>
      )}
    </div>
  );
}

function Metrics({ s, simple }: { s?: StreamMethodStatus; simple: boolean }) {
  if (!s) return null;
  const bits: string[] = [];
  // MJPEG 은 대상을 자동으로 고를 수 있다. 무엇을 골랐는지 안 보이면 왜 됐는지 모른다.
  if (s.streamID !== undefined) {
    const how =
      s.streamSource === "auto" ? "자동" : s.streamSource === "manual" ? "수동" : "기본";
    bits.push(`streamID ${s.streamID} ${how}`);
  }
  if (s.firstByteMs !== undefined) bits.push(`첫 응답 ${s.firstByteMs}ms`);
  if (s.framesReceived) bits.push(`${s.framesReceived} 프레임`);
  if (s.fps) bits.push(`${s.fps} fps`);
  if (!simple) {
    if (s.bytesReceived) bits.push(`${(s.bytesReceived / 1024).toFixed(0)} KB`);
    if (s.contentType) bits.push(s.contentType);
  }
  return <p className="mono mt-1 text-[10px] text-slate-500">{bits.join(" · ") || "—"}</p>;
}

export function StreamsSection({ simple = false }: { simple?: boolean }) {
  const notify = useStore((s) => s.notify);

  const [methods, setMethods] = useState<StreamMethodStatus[]>([]);
  const [busy, setBusy] = useState<string | undefined>();

  const [snapUrl, setSnapUrl] = useState<string | undefined>();
  const [mjpegOn, setMjpegOn] = useState(false);
  const [rtspOn, setRtspOn] = useState(false);
  const [rtspInfo, setRtspInfo] = useState<{ rtspUrl?: string; source?: string; log: string[] }>({
    log: [],
  });
  /**
   * <img src> 의 캐시 무효화 값.
   *
   * 여기에 Date.now() 를 인라인으로 쓰면 렌더마다 src 가 바뀌어 브라우저가
   * 스트림을 끊고 다시 연결한다. 상태 폴링으로 1초에 한 번씩 리렌더되므로
   * 곧바로 무한 재연결 루프가 되어 카메라를 두들기게 된다.
   * 재생을 켜는 순간에만 증가시켜 src 를 고정한다.
   */
  const [streamNonce, setStreamNonce] = useState(0);
  const snapTimer = useRef<number | undefined>(undefined);

  const byMethod = (m: StreamMethod): StreamMethodStatus | undefined =>
    methods.find((x) => x.method === m);

  const poll = useCallback(async () => {
    try {
      const r = await get<{
        methods: StreamMethodStatus[];
        bridge: { running: boolean; rtspUrl?: string; log: string[] };
      }>("/stream/status");
      setMethods(r.methods);
      setRtspInfo((prev) => ({
        ...prev,
        rtspUrl: r.bridge.rtspUrl ?? prev.rtspUrl,
        log: r.bridge.log,
      }));
      if (!r.bridge.running) setRtspOn(false);
    } catch {
      /* 폴링 실패는 조용히 넘긴다 */
    }
  }, []);

  useEffect(() => {
    void poll();
    const id = window.setInterval(() => void poll(), 1200);
    return () => window.clearInterval(id);
  }, [poll]);

  useEffect(() => () => window.clearInterval(snapTimer.current), []);

  /**
   * 간단 모드에서, 점검이 이미 "영상 됨"을 확인했으면 화면을 알아서 켜 준다.
   * 점검 결과에 성공이라 떠 있는데 아래 칸이 검은 채로 남아 있으면
   * 되는 건지 안 되는 건지 헷갈린다.
   *
   * RTSP 는 점검이 끝나면서 브릿지를 내리므로 여기서 켤 수 없다 — 그건 버튼 안내로 처리한다.
   */
  const autoShown = useRef(false);
  const mjpegState = byMethod("mjpeg")?.state;
  const snapState = byMethod("snapshot")?.state;

  useEffect(() => {
    if (!simple || autoShown.current) return;
    const mjpegOk = mjpegState === "ok" || mjpegState === "live";
    if (!mjpegOk && snapState !== "ok") return;

    autoShown.current = true;
    if (snapState === "ok") setSnapUrl(`/api/stream/snapshot?t=${Date.now()}`);
    if (mjpegOk) {
      setStreamNonce((n) => n + 1);
      setMjpegOn(true);
    }
  }, [simple, mjpegState, snapState]);

  const run = async (key: string, fn: () => Promise<void>): Promise<void> => {
    setBusy(key);
    try {
      await fn();
    } catch (e) {
      notify("err", e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(undefined);
      void poll();
    }
  };

  const shootSnapshot = (): void => setSnapUrl(`/api/stream/snapshot?t=${Date.now()}`);

  const toggleSnapshotLoop = (): void => {
    if (snapTimer.current) {
      window.clearInterval(snapTimer.current);
      snapTimer.current = undefined;
      return;
    }
    shootSnapshot();
    snapTimer.current = window.setInterval(shootSnapshot, 1000);
  };

  const toggleMjpeg = (): void => {
    setMjpegOn((on) => {
      if (!on) setStreamNonce((n) => n + 1);
      return !on;
    });
  };

  const startRtsp = (): Promise<void> =>
    run("rtsp", async () => {
      const r = await post<{ ok: boolean; rtspUrl: string; source: string; error?: string }>(
        "/stream/rtsp/start",
        {},
      );
      if (!r.ok) throw new Error(r.error ?? "브릿지 시작 실패");
      setRtspInfo((p) => ({ ...p, rtspUrl: r.rtspUrl, source: r.source }));
      setStreamNonce((n) => n + 1);
      setRtspOn(true);
      notify("ok", `RTSP 시작: ${r.rtspUrl}`);
    });

  const stopRtsp = (): Promise<void> =>
    run("rtsp", async () => {
      await post("/stream/rtsp/stop");
      setRtspOn(false);
    });

  const runAll = (): Promise<void> =>
    run("all", async () => {
      shootSnapshot();

      // 확인에 성공한 방식은 화면도 같이 켜 준다.
      // RTSP 만 켜고 MJPEG 은 안 켜면, 성공했는데도 안내문구가 남아 오류처럼 보인다.
      const mjpegResult = await post<StreamMethodStatus>("/stream/mjpeg/test", {
        durationMs: 4000,
      });
      await post("/stream/h264/test", { durationMs: 3000 });
      const rtspResult = await post<{ ok: boolean }>("/stream/rtsp/start", {});

      setStreamNonce((n) => n + 1);
      setMjpegOn(mjpegResult.state === "ok");
      setRtspOn(!!rtspResult.ok);

      const okCount = [mjpegResult.state === "ok", !!rtspResult.ok].filter(Boolean).length;
      notify("ok", `영상 확인 완료 — ${okCount}종이 재생됩니다.`);
    });

  const shownMethods: StreamMethod[] = simple
    ? ["snapshot", "mjpeg", "rtsp"]
    : ["snapshot", "mjpeg", "rtsp", "http-h264"];

  return (
    <div className="space-y-3">
      <Panel
        title={simple ? "영상" : "스트리밍 방식 비교"}
        right={
          <Btn tone="primary" onClick={() => void runAll()} busy={busy === "all"}>
            {simple ? "영상 확인" : "4방식 한 번에 확인"}
          </Btn>
        }
      >
        <div className={`grid gap-2 md:grid-cols-2 ${simple ? "xl:grid-cols-3" : "xl:grid-cols-4"}`}>
          {shownMethods.map((m) => {
            const s = byMethod(m);
            return (
              <div key={m} className="rounded border border-slate-700/60 p-2">
                <div className="flex items-center justify-between">
                  <span className="text-[12px] font-semibold text-slate-200">
                    {simple ? LABELS[m].short : LABELS[m].title}
                  </span>
                  <StateBadge s={s} />
                </div>
                {!simple && (
                  <p className="mt-1 text-[10px] leading-tight text-slate-500">{LABELS[m].note}</p>
                )}
                <Metrics s={s} simple={simple} />
                {s?.error && (
                  <p className="mono mt-1 rounded bg-rose-950/50 p-1 text-[10px] leading-relaxed text-rose-300">
                    {s.error}
                  </p>
                )}
              </div>
            );
          })}
        </div>
        {simple && (
          <p className="mt-2 text-[10px] leading-relaxed text-slate-500">
            셋 중 <b className="text-slate-300">하나만 성공해도</b> 이 카메라의 영상은 가져올 수
            있습니다. 보통 RTSP 가 가장 잘 됩니다.
            <br />
            RTSP 영상은 아래 <b className="text-slate-300">시작</b> 버튼을 눌러 주세요 (첫 화면까지
            3초쯤 걸립니다).
          </p>
        )}
      </Panel>

      <div className="grid gap-3 xl:grid-cols-3">
        <Panel
          title={simple ? "사진 1장" : "① 스냅샷"}
          right={
            simple ? (
              <Btn tone="ghost" onClick={shootSnapshot}>
                다시 찍기
              </Btn>
            ) : (
              <div className="flex gap-1">
                <Btn tone="ghost" onClick={shootSnapshot}>
                  1장
                </Btn>
                <Btn tone="ghost" onClick={toggleSnapshotLoop}>
                  {snapTimer.current ? "반복 중지" : "1초 반복"}
                </Btn>
              </div>
            )
          }
        >
          <div className="flex aspect-video items-center justify-center overflow-hidden rounded bg-black">
            {snapUrl ? (
              <img
                src={snapUrl}
                alt="스냅샷"
                className="h-full w-full object-contain"
                onError={() => notify("err", "스냅샷 실패 — 상태 카드의 오류 내용을 확인하세요")}
              />
            ) : (
              <span className="text-[11px] text-slate-500">
                {simple ? "위의 영상 확인을 누르세요" : "1장 버튼을 누르세요"}
              </span>
            )}
          </div>
        </Panel>

        <Panel
          title={simple ? "MJPEG 영상" : "② MJPEG 직결"}
          right={
            <Btn tone={mjpegOn ? "danger" : "primary"} onClick={toggleMjpeg}>
              {mjpegOn ? "중지" : "재생"}
            </Btn>
          }
        >
          <VideoBox
            on={mjpegOn}
            src={`/proxy/mjpeg?t=${streamNonce}`}
            alt="MJPEG"
            status={byMethod("mjpeg")}
            idleHint={
              byMethod("mjpeg")?.streamID !== undefined
                ? `재생을 누르면 시작합니다.\n직전 대상은 streamID ${byMethod("mjpeg")?.streamID} 였습니다.`
                : "재생을 누르면 시작합니다.\nMJPEG 로 설정된 스트림을 자동으로 찾습니다."
            }
            onError={() => notify("err", "MJPEG 재생 실패 — 상태 카드의 오류 내용을 확인하세요")}
          />
        </Panel>

        <Panel
          title={simple ? "RTSP 영상" : "③ RTSP → FFmpeg"}
          right={
            <Btn
              tone={rtspOn ? "danger" : "primary"}
              busy={busy === "rtsp"}
              onClick={() => void (rtspOn ? stopRtsp() : startRtsp())}
            >
              {rtspOn ? "중지" : "시작"}
            </Btn>
          }
        >
          <VideoBox
            on={rtspOn}
            src={`/proxy/rtsp?t=${streamNonce}`}
            alt="RTSP"
            status={byMethod("rtsp")}
            idleHint="시작을 누르면 FFmpeg 가 변환합니다."
          />
          {rtspInfo.rtspUrl && (
            <p className="mono mt-1 break-all text-[10px] text-slate-400">
              {rtspInfo.rtspUrl}
              {!simple && rtspInfo.source && (
                <span className="text-slate-600"> ({rtspInfo.source})</span>
              )}
            </p>
          )}
          {/* FFmpeg 로그가 곧 실패 원인이다. 접어 두되 항상 접근 가능하게. */}
          {rtspInfo.log.length > 0 && (
            <details className="mt-1">
              <summary className="cursor-pointer text-[10px] text-slate-500 hover:text-slate-300">
                FFmpeg 로그 ({rtspInfo.log.length}줄)
              </summary>
              <pre className="mono mt-1 max-h-32 overflow-auto whitespace-pre-wrap rounded bg-black/60 p-1 text-[10px] text-slate-400">
                {rtspInfo.log.slice(-20).join("\n")}
              </pre>
            </details>
          )}
        </Panel>
      </div>

      {!simple && (
        <Panel title="④ HTTP H.264 수신 확인">
          <div className="flex items-center gap-3">
            <Btn
              onClick={() =>
                void run("h264", async () => {
                  const s = await post<StreamMethodStatus>("/stream/h264/test", {
                    durationMs: 4000,
                  });
                  notify(
                    s.state === "ok" ? "ok" : "err",
                    s.state === "ok" ? `${s.bytesReceived} bytes 수신` : (s.error ?? "실패"),
                  );
                })
              }
              busy={busy === "h264"}
            >
              4초간 수신 확인
            </Btn>
            <p className="text-[11px] text-slate-500">
              multipart 안에 H.264 가 들어오는 방식입니다. 디코더가 필요해 RTSP 대비 실익은 적지만,
              RTSP 포트(554)가 막힌 망에서는 대안이 됩니다.
            </p>
          </div>
        </Panel>
      )}
    </div>
  );
}
