/**
 * 하단 고정 로그 콘솔.
 *
 * 어느 탭에 있든 방금 나간 요청과 raw 응답이 보여야 한다.
 * 이 도구에서 가장 자주 보게 되는 영역이므로 항상 화면에 남긴다.
 */

import { useEffect, useRef, useState } from "react";
import type { CgiTransaction } from "@shared/types";
import { useStore } from "../store/useStore";
import { Badge } from "./ui";

function statusTone(tx: CgiTransaction): "green" | "red" | "amber" {
  if (tx.error) return "red";
  if (!tx.ok) return "amber";
  return "green";
}

function Row({ tx }: { tx: CgiTransaction }) {
  const [open, setOpen] = useState(false);
  const url = tx.request.url;
  const short = url.replace(/^https?:\/\/[^/]+/, "");

  return (
    <div className="border-b border-slate-800/60 last:border-0">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="mono flex w-full items-center gap-2 px-2 py-1 text-left text-[11px] hover:bg-slate-800/40"
      >
        <span className="shrink-0 text-slate-500">{tx.ts.slice(11, 23)}</span>
        <Badge tone={statusTone(tx)}>
          {tx.error ? "ERR" : (tx.response?.status ?? "—")}
        </Badge>
        <span className="shrink-0 text-slate-400">{tx.durationMs}ms</span>
        <span className="shrink-0 text-slate-300">{tx.label}</span>
        <span className="truncate text-slate-500">{short}</span>
      </button>

      {open && (
        <div className="mono space-y-2 bg-black/40 px-3 py-2 text-[11px]">
          <div>
            <span className="text-slate-500">요청 </span>
            <span className="break-all text-sky-300">{url}</span>
          </div>
          <div className="text-slate-500">
            인증 {tx.request.authMode}
            {tx.response && ` · content-type ${tx.response.contentType || "(없음)"} · ${tx.response.bodyBytes} bytes`}
          </div>
          {tx.error && <div className="text-rose-300">오류: {tx.error}</div>}
          {tx.parsed?.error && (
            <div className="text-amber-300">장비 오류 코드: {tx.parsed.error.code}</div>
          )}
          {tx.response?.bodyRaw !== undefined && (
            <pre className="max-h-56 overflow-auto whitespace-pre-wrap break-all rounded bg-black/60 p-2 text-slate-300">
              {tx.response.bodyRaw || "(빈 본문)"}
            </pre>
          )}
          {tx.parsed && tx.parsed.unparsedLines.length > 0 && (
            <div className="text-amber-300">
              해석 못 한 줄 {tx.parsed.unparsedLines.length}개 — 형식이 문서와 다를 수 있습니다
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function LogConsole() {
  const logs = useStore((s) => s.logs);
  const clearLogs = useStore((s) => s.clearLogs);
  const recordingFile = useStore((s) => s.recordingFile);

  const mode = useStore((s) => s.mode);
  // 간단 모드에서는 기본으로 접어 둔다. 필요하면 언제든 펼 수 있다.
  const [collapsed, setCollapsed] = useState(mode === "simple");
  const [filter, setFilter] = useState("");
  const [onlyProblems, setOnlyProblems] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const [pinned, setPinned] = useState(true);

  const visible = logs.filter((tx) => {
    if (onlyProblems && tx.ok && !tx.error) return false;
    if (!filter) return true;
    const hay = `${tx.label} ${tx.request.url} ${tx.response?.bodyRaw ?? ""}`.toLowerCase();
    return hay.includes(filter.toLowerCase());
  });

  useEffect(() => {
    if (pinned && scroller.current) {
      scroller.current.scrollTop = scroller.current.scrollHeight;
    }
  }, [visible.length, pinned]);

  const problems = logs.filter((t) => !t.ok || t.error).length;

  return (
    <div className="flex shrink-0 flex-col border-t border-slate-700 bg-slate-950/90">
      <div className="flex items-center gap-2 px-2 py-1">
        <button
          type="button"
          onClick={() => setCollapsed((v) => !v)}
          className="text-[11px] font-semibold text-slate-300 hover:text-white"
        >
          {collapsed ? "▲" : "▼"} 로그
        </button>
        <Badge tone="slate">{logs.length}건</Badge>
        {problems > 0 && <Badge tone="amber">문제 {problems}</Badge>}

        <input
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder="필터 (URL·본문·이름)"
          className="mono ml-2 h-6 w-56 text-[11px]"
        />
        <label className="flex items-center gap-1 text-[11px] text-slate-400">
          <input
            type="checkbox"
            checked={onlyProblems}
            onChange={(e) => setOnlyProblems(e.target.checked)}
          />
          실패만
        </label>
        <label className="flex items-center gap-1 text-[11px] text-slate-400">
          <input type="checkbox" checked={pinned} onChange={(e) => setPinned(e.target.checked)} />
          자동 스크롤
        </label>

        <div className="ml-auto flex items-center gap-2">
          {recordingFile && (
            <span className="mono truncate text-[10px] text-slate-500" title={recordingFile}>
              기록 → {recordingFile.split(/[\\/]/).pop()}
            </span>
          )}
          <button
            type="button"
            onClick={() => void clearLogs()}
            className="text-[11px] text-slate-400 hover:text-rose-300"
          >
            비우기
          </button>
        </div>
      </div>

      {!collapsed && (
        <div ref={scroller} className="h-52 overflow-y-auto border-t border-slate-800">
          {visible.length === 0 ? (
            <p className="p-4 text-center text-[11px] text-slate-600">
              아직 요청이 없습니다. 연결 탭에서 프로브를 실행해 보세요.
            </p>
          ) : (
            visible.map((tx) => <Row key={tx.id} tx={tx} />)
          )}
        </div>
      )}
    </div>
  );
}
