interface EvalBarProps {
  cp: number | null;
  mate: number | null;
  label: string;
  depth?: number;
  source?: string;
  orientation: "white" | "black";
}

export function EvalBar({ cp, mate, label, depth, source, orientation }: EvalBarProps) {
  // Compute white percentage between 4% and 96%
  let whitePct = 50;
  if (mate !== null && mate !== undefined) {
    whitePct = mate > 0 ? 96 : 4;
  } else if (cp !== null && cp !== undefined) {
    const clamped = Math.max(-800, Math.min(800, cp));
    // Smooth sigmoid-like mapping
    whitePct = 50 + 46 * Math.tanh(clamped / 350);
  }
  const leftPct = orientation === "white" ? whitePct : 100 - whitePct;

  return (
    <div className="w-full max-w-[min(100vw-1rem,520px)] mx-auto flex items-center gap-2">
      <div className="relative flex-1 h-4 rounded-full overflow-hidden bg-slate-800 border border-slate-700/80">
        <div
          className={`h-full transition-all duration-300 ${
            orientation === "white" ? "bg-slate-100" : "bg-slate-950"
          }`}
          style={{ width: `${leftPct}%` }}
        />
        <div
          className={`absolute inset-y-0 right-0 transition-all duration-300 ${
            orientation === "white" ? "bg-slate-950" : "bg-slate-100"
          }`}
          style={{ width: `${100 - leftPct}%` }}
        />
        <div className="absolute inset-0 flex items-center justify-center">
          <span className="text-[11px] font-bold px-1.5 py-0.5 rounded bg-slate-900/80 text-slate-100 leading-none">
            {label}
          </span>
        </div>
      </div>
      {depth ? (
        <span className="text-[11px] text-slate-400 shrink-0 tabular-nums">
          {source === "cloud" ? "Cloud" : "SF"} d{depth}
        </span>
      ) : null}
    </div>
  );
}
