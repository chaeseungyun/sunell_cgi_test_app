import { useEffect } from "react";
import { useStore, type TabId, type UiMode } from "./store/useStore";
import { LogConsole } from "./components/LogConsole";
import { Badge } from "./components/ui";
import { ConnectPage } from "./pages/ConnectPage";
import { CheckPage } from "./pages/CheckPage";
import { DevicePage } from "./pages/DevicePage";
import { StreamPage } from "./pages/StreamPage";
import { PtzPage } from "./pages/PtzPage";
import { LogsPage } from "./pages/LogsPage";

/** 간단 모드는 "연결 → 점검 → 조작" 3단계로 끝난다. */
const SIMPLE_TABS: { id: TabId; label: string }[] = [
  { id: "connect", label: "연결" },
  { id: "check", label: "점검" },
  { id: "ptz", label: "조작" },
];

const EXPERT_TABS: { id: TabId; label: string }[] = [
  { id: "connect", label: "연결" },
  { id: "device", label: "장비" },
  { id: "stream", label: "스트리밍" },
  { id: "ptz", label: "PTZ·프리셋" },
  { id: "logs", label: "로그·리포트" },
];

export function App() {
  const tab = useStore((s) => s.tab);
  const setTab = useStore((s) => s.setTab);
  const mode = useStore((s) => s.mode);
  const setMode = useStore((s) => s.setMode);
  const target = useStore((s) => s.target);
  const family = useStore((s) => s.family);
  const writeEnabled = useStore((s) => s.writeEnabled);
  const setWriteEnabled = useStore((s) => s.setWriteEnabled);
  const refreshState = useStore((s) => s.refreshState);
  const connectLogStream = useStore((s) => s.connectLogStream);
  const toast = useStore((s) => s.toast);

  const simple = mode === "simple";
  const tabs = simple ? SIMPLE_TABS : EXPERT_TABS;

  useEffect(() => {
    void refreshState();
    connectLogStream();
  }, [refreshState, connectLogStream]);

  // 간단 모드로 돌아가면 쓰기 권한은 자동으로 내린다. 실수로 남의 장비를 바꾸지 않도록.
  useEffect(() => {
    if (simple && writeEnabled) void setWriteEnabled(false);
  }, [simple, writeEnabled, setWriteEnabled]);

  return (
    <div className="flex h-full flex-col">
      <header className="flex shrink-0 items-center gap-3 border-b border-slate-700 bg-slate-900/70 px-3 py-2">
        <h1 className="text-[13px] font-bold tracking-tight text-slate-100">CGI Camera Lab</h1>

        <nav className="flex gap-1">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id)}
              className={`rounded px-3 py-1 text-[12px] font-medium transition-colors ${
                tab === t.id
                  ? "bg-sky-600 text-white"
                  : "text-slate-400 hover:bg-slate-700/60 hover:text-slate-200"
              }`}
            >
              {t.label}
            </button>
          ))}
        </nav>

        <div className="ml-auto flex items-center gap-2">
          <span className="mono text-[11px] text-slate-400">
            {target.host}:{target.port}
            {!simple && target.basePath}
          </span>
          {!simple && <Badge tone="sky">{target.authMode}</Badge>}
          {family && <Badge tone="violet">{family}</Badge>}

          {/* 쓰기 모드는 남의 장비를 바꾸는 스위치라 전문가 모드에서만 노출한다 */}
          {!simple && (
            <button
              type="button"
              onClick={() => void setWriteEnabled(!writeEnabled)}
              className={`rounded border px-2 py-1 text-[11px] font-semibold transition-colors ${
                writeEnabled
                  ? "border-rose-500 bg-rose-700 text-white"
                  : "border-slate-600 bg-slate-800 text-slate-400 hover:text-slate-200"
              }`}
              title="켜면 프리셋 등록/삭제와 스트림 인코더 변경이 가능해집니다"
            >
              {writeEnabled ? "🔓 쓰기 모드 ON" : "🔒 읽기 전용"}
            </button>
          )}

          <select
            value={mode}
            onChange={(e) => setMode(e.target.value as UiMode)}
            className="text-[11px]"
            title="전문가 모드에서는 스펙 편집·임의 요청·쓰기 작업 같은 고급 기능이 열립니다"
          >
            <option value="simple">간단</option>
            <option value="expert">전문가</option>
          </select>
        </div>
      </header>

      {toast && (
        <div
          className={`shrink-0 px-3 py-1.5 text-[12px] ${
            toast.kind === "err"
              ? "bg-rose-900/70 text-rose-200"
              : "bg-emerald-900/60 text-emerald-200"
          }`}
        >
          {toast.text}
        </div>
      )}

      <main className="flex-1 overflow-y-auto p-3">
        {tab === "connect" && <ConnectPage />}
        {tab === "check" && <CheckPage />}
        {tab === "device" && <DevicePage />}
        {tab === "stream" && <StreamPage />}
        {tab === "ptz" && <PtzPage />}
        {tab === "logs" && <LogsPage />}
      </main>

      <LogConsole />
    </div>
  );
}
