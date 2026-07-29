/** 화면 전반에서 재사용하는 최소 UI 조각들. */

import type { ReactNode } from "react";

export function Panel({
  title,
  right,
  children,
  className = "",
}: {
  title?: ReactNode;
  right?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={`rounded-lg border border-slate-700/60 bg-slate-900/40 ${className}`}>
      {title && (
        <header className="flex items-center justify-between gap-3 border-b border-slate-700/60 px-3 py-2">
          <h2 className="text-[13px] font-semibold text-slate-200">{title}</h2>
          {right}
        </header>
      )}
      <div className="p-3">{children}</div>
    </section>
  );
}

type BtnTone = "default" | "primary" | "danger" | "ghost" | "warn";

const TONES: Record<BtnTone, string> = {
  default: "bg-slate-700/70 hover:bg-slate-600 text-slate-100 border-slate-600",
  primary: "bg-sky-600 hover:bg-sky-500 text-white border-sky-500",
  danger: "bg-rose-700 hover:bg-rose-600 text-white border-rose-600",
  warn: "bg-amber-600 hover:bg-amber-500 text-white border-amber-500",
  ghost: "bg-transparent hover:bg-slate-700/50 text-slate-300 border-slate-700",
};

export function Btn({
  children,
  onClick,
  tone = "default",
  disabled,
  busy,
  title,
  className = "",
  onPointerDown,
  onPointerUp,
  onPointerLeave,
}: {
  children: ReactNode;
  onClick?: () => void;
  tone?: BtnTone;
  disabled?: boolean;
  busy?: boolean;
  title?: string;
  className?: string;
  onPointerDown?: () => void;
  onPointerUp?: () => void;
  onPointerLeave?: () => void;
}) {
  return (
    <button
      type="button"
      title={title}
      disabled={disabled || busy}
      onClick={onClick}
      onPointerDown={onPointerDown}
      onPointerUp={onPointerUp}
      onPointerLeave={onPointerLeave}
      className={`rounded border px-2.5 py-1.5 text-[12px] font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${TONES[tone]} ${className}`}
    >
      {busy ? "…" : children}
    </button>
  );
}

export function Field({
  label,
  children,
  hint,
}: {
  label: string;
  children: ReactNode;
  hint?: string;
}) {
  return (
    <label className="flex flex-col gap-1">
      <span className="text-[11px] uppercase tracking-wide text-slate-400">{label}</span>
      {children}
      {hint && <span className="text-[10px] text-slate-500">{hint}</span>}
    </label>
  );
}

export function Badge({
  children,
  tone = "slate",
}: {
  children: ReactNode;
  tone?: "slate" | "green" | "red" | "amber" | "sky" | "violet";
}) {
  const tones = {
    slate: "bg-slate-700/60 text-slate-300 border-slate-600",
    green: "bg-emerald-900/50 text-emerald-300 border-emerald-700",
    red: "bg-rose-900/50 text-rose-300 border-rose-700",
    amber: "bg-amber-900/50 text-amber-300 border-amber-700",
    sky: "bg-sky-900/50 text-sky-300 border-sky-700",
    violet: "bg-violet-900/50 text-violet-300 border-violet-700",
  };
  return (
    <span className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${tones[tone]}`}>
      {children}
    </span>
  );
}

/** key=value 표. raw 응답을 그대로 보여줄 때 쓴다. */
export function KvTable({ data, max }: { data: Record<string, string>; max?: number }) {
  const entries = Object.entries(data);
  const shown = max ? entries.slice(0, max) : entries;
  if (!shown.length) return <p className="text-[12px] text-slate-500">(없음)</p>;
  return (
    <table className="mono w-full text-[11px]">
      <tbody>
        {shown.map(([k, v]) => (
          <tr key={k} className="border-b border-slate-800/60 last:border-0">
            <td className="w-1/3 py-0.5 pr-2 align-top text-slate-400">{k}</td>
            <td className="py-0.5 break-all text-slate-200">{v || "(빈 값)"}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** 접었다 펼 수 있는 raw 본문 블록. 파싱을 못 믿을 때 여기를 본다. */
export function RawBlock({ text, label = "raw 응답" }: { text?: string; label?: string }) {
  if (!text) return null;
  return (
    <details className="mt-2">
      <summary className="cursor-pointer text-[11px] text-slate-400 hover:text-slate-200">
        {label} ({text.length} chars)
      </summary>
      <pre className="mono mt-1 max-h-64 overflow-auto whitespace-pre-wrap break-all rounded bg-black/50 p-2 text-[11px] text-slate-300">
        {text}
      </pre>
    </details>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="py-6 text-center text-[12px] text-slate-500">{children}</p>;
}
