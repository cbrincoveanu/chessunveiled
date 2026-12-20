import { useEffect, useMemo, useRef, useState } from "react";
import { Chess } from "chess.js";
import {
  AlertTriangle,
  ArrowLeft,
  BookOpen,
  Cpu,
  ExternalLink,
  FlipVertical,
  GitMerge,
  Loader2,
  Radar,
  RotateCcw,
  Swords,
  X,
} from "lucide-react";
import { api } from "../api";
import { ChessBoard } from "../components/ChessBoard";
import { EvalBar } from "../components/EvalBar";
import { ensureEval } from "../engine/evalFlow";
import type {
  ArrowShape,
  Color,
  ConflictFocus,
  ConflictItem,
  EvalData,
  GapScanResult,
  PositionDetail,
  RepertoireSummary,
  SettingsData,
  StudyInfo,
} from "../types";

interface RepertoireViewProps {
  studies: StudyInfo[];
  summary: RepertoireSummary | null;
  settings: SettingsData | null;
  embedded?: boolean;
  conflictFocus?: ConflictFocus | null;
  onConflictFocusHandled?: () => void;
  onRefreshSummary?: () => Promise<void>;
  onTrainFromPosition: (color: Color, startFen: string, studyId?: string | null) => void;
}

const START_FULL_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

interface HistoryStep {
  fen: string;
  san: string;
  uci: string;
}

export function RepertoireView({
  studies,
  summary,
  settings,
  embedded = false,
  conflictFocus,
  onConflictFocusHandled,
  onRefreshSummary,
  onTrainFromPosition,
}: RepertoireViewProps) {
  const [color, setColor] = useState<Color>(() => {
    if (summary) {
      if (summary.white.total_edges > 0 && summary.black.total_edges === 0) {
        return "white";
      }
      if (summary.black.total_edges > 0 && summary.white.total_edges === 0) {
        return "black";
      }
    }
    return "white";
  });
  const [orientation, setOrientation] = useState<Color>("white");
  const [studyId, setStudyId] = useState<string>("");
  const [steps, setSteps] = useState<HistoryStep[]>([]);
  const [position, setPosition] = useState<PositionDetail | null>(null);
  const [evalData, setEvalData] = useState<EvalData | null>(null);
  const [evalLoading, setEvalLoading] = useState(false);
  const [conflicts, setConflicts] = useState<ConflictItem[]>([]);
  const [showConflicts, setShowConflicts] = useState(false);
  const conflictPanelRef = useRef<HTMLDivElement | null>(null);
  const scrollToConflictsRef = useRef(false);
  const [loadingPos, setLoadingPos] = useState(false);
  const [gapOpen, setGapOpen] = useState(false);
  const [gapLoading, setGapLoading] = useState(false);
  const [gapJobId, setGapJobId] = useState<string | null>(null);
  const [gapProgress, setGapProgress] = useState<string | null>(null);
  const [gapResult, setGapResult] = useState<GapScanResult | null>(null);

  const currentFen = steps.length > 0 ? steps[steps.length - 1].fen : START_FULL_FEN;
  const lastMove: [string, string] | null =
    steps.length > 0
      ? [steps[steps.length - 1].uci.slice(0, 2), steps[steps.length - 1].uci.slice(2, 4)]
      : null;

  useEffect(() => {
    setOrientation(color);
  }, [color]);

  const refreshConflicts = async () => {
    try {
      const res = await api.getConflicts(color, studyId || null);
      setConflicts(res.conflicts);
    } catch {
      setConflicts([]);
    }
  };

  const toggleConflictDismiss = async (item: ConflictItem) => {
    try {
      if (item.dismissed) {
        await api.restoreConflict(color, item.norm_fen);
      } else {
        await api.dismissConflict(color, item.norm_fen);
      }
      await refreshConflicts();
      if (position && position.norm_fen === item.norm_fen) {
        setPosition({
          ...position,
          is_conflict_dismissed: !item.dismissed,
        });
      }
      if (onRefreshSummary) await onRefreshSummary();
    } catch {
      // ignore transient error
    }
  };

  const activeConflictCount = conflicts.filter((c) => !c.dismissed).length;

  useEffect(() => {
    void refreshConflicts();
  }, [color, studyId, studies]);

  useEffect(() => {
    if (!conflictFocus) return;
    setColor(conflictFocus.color);
    setStudyId("");
    setShowConflicts(true);
    scrollToConflictsRef.current = true;
    onConflictFocusHandled?.();
  }, [conflictFocus?.nonce]);

  useEffect(() => {
    if (!scrollToConflictsRef.current || !showConflicts || conflicts.length === 0) return;
    scrollToConflictsRef.current = false;
    const frame = window.requestAnimationFrame(() => {
      conflictPanelRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [showConflicts, conflicts.length, conflictFocus?.nonce]);

  useEffect(() => {
    api
      .getGapSnapshot(color, studyId || null, null)
      .then((res) => setGapResult(res.snapshot))
      .catch(() => setGapResult(null));
  }, [color, studyId]);

  useEffect(() => {
    if (!gapJobId) return;
    let cancelled = false;
    const timer = window.setInterval(() => {
      void api
        .getJob<GapScanResult>(gapJobId)
        .then((job) => {
          if (cancelled) return;
          setGapProgress(job.message);
          if (job.status === "completed" && job.result) {
            setGapResult(job.result);
            setGapProgress(null);
            setGapLoading(false);
            setGapJobId(null);
          } else if (job.status === "failed") {
            setGapProgress(job.error || "Gap scan failed");
            setGapLoading(false);
            setGapJobId(null);
          }
        })
        .catch((err) => {
          if (cancelled) return;
          setGapProgress(err instanceof Error ? err.message : "Gap scan failed");
          setGapLoading(false);
          setGapJobId(null);
        });
    }, 800);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [gapJobId]);

  useEffect(() => {
    let cancelled = false;
    setLoadingPos(true);
    setEvalData(null);
    api
      .getPosition({
        color,
        fen: currentFen,
        study_id: studyId || null,
        include_explorer: true,
        include_eval: false,
      })
      .then((res) => {
        if (cancelled) return;
        setPosition(res);
        setEvalData(res.eval);
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setLoadingPos(false);
      });
    return () => {
      cancelled = true;
    };
  }, [color, currentFen, studyId]);

  const playUci = (uci: string) => {
    try {
      const chess = new Chess(currentFen);
      const mv = chess.move({
        from: uci.slice(0, 2),
        to: uci.slice(2, 4),
        promotion: uci.length > 4 ? uci[4] : undefined,
      });
      if (!mv) return;
      setSteps((prev) => [...prev, { fen: chess.fen(), san: mv.san, uci }]);
    } catch {
      // ignore invalid
    }
  };

  const jumpToPath = (path: Array<{ uci: string; san: string }>) => {
    const chess = new Chess(START_FULL_FEN);
    const nextSteps: HistoryStep[] = [];
    for (const p of path) {
      const mv = chess.move({
        from: p.uci.slice(0, 2),
        to: p.uci.slice(2, 4),
        promotion: p.uci.length > 4 ? p.uci[4] : undefined,
      });
      if (!mv) break;
      nextSteps.push({ fen: chess.fen(), san: mv.san, uci: p.uci });
    }
    setSteps(nextSteps);
    setShowConflicts(false);
  };

  const requestEval = async () => {
    setEvalLoading(true);
    try {
      const res = await ensureEval(
        currentFen,
        settings?.browser_engine_depth ?? 18
      );
      setEvalData(res);
    } catch {
      // ignore
    } finally {
      setEvalLoading(false);
    }
  };

  const startGapScan = async () => {
    setGapOpen(true);
    setGapLoading(true);
    setGapProgress("Starting Explorer scan…");
    try {
      const res = await api.startGapScan({
        color,
        study_id: studyId || null,
      });
      setGapJobId(res.job_id);
    } catch (err) {
      setGapProgress(err instanceof Error ? err.message : "Could not start gap scan");
      setGapLoading(false);
    }
  };

  const shapes: ArrowShape[] = useMemo(() => {
    const arr: ArrowShape[] = [];
    if (position) {
      for (const m of position.moves) {
        arr.push({
          orig: m.move_uci.slice(0, 2),
          dest: m.move_uci.slice(2, 4),
          brush: position.is_conflict
            ? "red"
            : position.is_user_turn
            ? "green"
            : "yellow",
        });
      }
      for (const a of position.arrival_arrows) {
        arr.push(a);
      }
    }
    if (evalData?.best_move_uci) {
      arr.push({
        orig: evalData.best_move_uci.slice(0, 2),
        dest: evalData.best_move_uci.slice(2, 4),
        brush: "blue",
      });
    }
    return arr;
  }, [position, evalData]);

  const studiesForColor = studies.filter(
    (s) => s.enabled && s.chapters.some((ch) => ch.color === color)
  );
  const studyNames = useMemo(
    () => new Map(studies.map((study) => [study.study_id, study.name])),
    [studies]
  );

  return (
    <div className={embedded ? "" : "max-w-6xl mx-auto px-2 sm:px-4 pt-2 pb-24 md:py-5"}>
      <div className="grid grid-cols-1 md:grid-cols-[420px_minmax(0,1fr)] lg:grid-cols-[500px_minmax(0,1fr)] gap-4 items-start">
        {/* Left: Board + Controls */}
        <div className="min-w-0 w-full space-y-2.5">
          {/* Top bar: Color + Study Filter + Conflicts pill */}
          <div className="board-frame flex items-center gap-2 flex-wrap">
            <div className="inline-flex rounded-lg bg-slate-900 border border-slate-800 p-0.5">
              {(["white", "black"] as const).map((c) => (
                <button
                  key={c}
                  onClick={() => {
                    setColor(c);
                    setStudyId("");
                    setSteps([]);
                  }}
                  className={`px-3 py-1 rounded-md text-xs font-semibold capitalize transition ${
                    color === c
                      ? "bg-emerald-500/20 text-emerald-300"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  {c}
                </button>
              ))}
            </div>

            <select
              value={studyId}
              onChange={(e) => {
                setStudyId(e.target.value);
                setSteps([]);
              }}
              className="flex-1 min-w-[130px] bg-slate-900 border border-slate-800 rounded-lg px-2.5 py-1.5 text-xs text-slate-200"
            >
              <option value="">All {color} studies</option>
              {studiesForColor.map((s) => (
                <option key={s.study_id} value={s.study_id}>
                  {s.name}
                </option>
              ))}
            </select>

            {conflicts.length > 0 && (
              <button
                onClick={() => setShowConflicts((v) => !v)}
                className={`flex items-center gap-1 px-2.5 py-1.5 rounded-lg border text-xs font-semibold ${
                  activeConflictCount > 0
                    ? "bg-rose-500/15 border-rose-500/40 text-rose-300"
                    : "bg-slate-900 border-slate-700 text-slate-300"
                }`}
              >
                <AlertTriangle className="w-3.5 h-3.5" />
                {activeConflictCount > 0
                  ? `${activeConflictCount} Conflict${activeConflictCount > 1 ? "s" : ""}`
                  : `${conflicts.length} Alternative${conflicts.length > 1 ? "s" : ""}`}
              </button>
            )}

            <button
              onClick={() => {
                setGapOpen((value) => !value);
                if (!gapOpen && !gapResult && !gapLoading) void startGapScan();
              }}
              className={`flex items-center gap-1 px-2.5 py-1.5 rounded-lg border text-xs font-semibold ${
                gapOpen
                  ? "bg-sky-500/15 border-sky-500/40 text-sky-300"
                  : "bg-slate-900 border-slate-800 text-slate-300 hover:text-sky-300"
              }`}
            >
              <Radar className="w-3.5 h-3.5" />
              Find Gaps
            </button>
          </div>

          {evalData && (
            <EvalBar
              cp={evalData.cp}
              mate={evalData.mate}
              label={evalData.label}
              depth={evalData.depth}
              source={evalData.source}
              orientation={orientation}
            />
          )}

          <ChessBoard
            fen={currentFen}
            orientation={orientation}
            interactive
            movableColor="both"
            lastMove={lastMove}
            shapes={shapes}
            onMove={playUci}
          />

          {/* Board controls */}
          <div className="board-frame flex items-center gap-1.5 flex-wrap">
            <button
              onClick={() => setSteps([])}
              disabled={steps.length === 0}
              className="p-2 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 disabled:opacity-40"
              title="Reset to start"
            >
              <RotateCcw className="w-4 h-4" />
            </button>
            <button
              onClick={() => setSteps((s) => s.slice(0, -1))}
              disabled={steps.length === 0}
              className="p-2 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 disabled:opacity-40"
              title="Step back"
            >
              <ArrowLeft className="w-4 h-4" />
            </button>
            <button
              onClick={() => setOrientation((o) => (o === "white" ? "black" : "white"))}
              className="p-2 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200"
              title="Flip board"
            >
              <FlipVertical className="w-4 h-4" />
            </button>
            <button
              onClick={() => void requestEval()}
              disabled={evalLoading}
              className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-medium text-sky-300"
            >
              <Cpu className="w-3.5 h-3.5" />
              {evalLoading ? "Evaluating..." : evalData ? "Re-eval" : "Engine Eval"}
            </button>
            <button
              onClick={() => onTrainFromPosition(color, currentFen, studyId || null)}
              className="ml-auto flex items-center gap-1.5 px-3 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-slate-950"
            >
              <Swords className="w-3.5 h-3.5" />
              Spar From Here
            </button>
          </div>
        </div>

        {/* Right: Position Info, Conflicts, Annotations, Explorer */}
        <div className="min-w-0 w-full space-y-3">
          {/* Breadcrumb move line */}
          {steps.length > 0 && (
            <div className="p-2.5 rounded-xl bg-[#161d26] border border-slate-800 flex flex-wrap items-center gap-1 text-xs font-mono">
              <button
                onClick={() => setSteps([])}
                className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-400 hover:text-slate-100"
              >
                Start
              </button>
              {steps.map((st, idx) => (
                <button
                  key={idx}
                  onClick={() => setSteps(steps.slice(0, idx + 1))}
                  className={`px-1.5 py-0.5 rounded transition ${
                    idx === steps.length - 1
                      ? "bg-emerald-500/20 text-emerald-300 font-semibold"
                      : "text-slate-300 hover:bg-slate-800"
                  }`}
                >
                  {idx % 2 === 0 ? `${Math.floor(idx / 2) + 1}. ` : ""}
                  {st.san}
                </button>
              ))}
            </div>
          )}

          {/* Conflicts Panel */}
          {showConflicts && conflicts.length > 0 && (
            <div
              ref={conflictPanelRef}
              className="p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/30 space-y-2.5"
            >
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold text-rose-300 uppercase tracking-wide">
                  Repertoire Conflicts ({conflicts.length})
                </h3>
                <button
                  onClick={() => setShowConflicts(false)}
                  className="text-xs text-slate-400 hover:text-slate-200"
                >
                  Close
                </button>
              </div>
              <p className="text-xs text-rose-200/80">
                Multiple moves exist for your side in the same position across chapters or
                studies. Click a line to jump to it; some are intentional alternative systems,
                others are accidental disagreements between sources.
              </p>
              <div className="space-y-2 max-h-80 overflow-y-auto pr-0.5">
                {conflicts.map((c, idx) => (
                  <div
                    key={`${c.norm_fen}-${idx}`}
                    className={`p-2.5 rounded-lg border text-xs space-y-1.5 ${
                      c.dismissed
                        ? "bg-slate-900/50 border-slate-700/70 opacity-80"
                        : "bg-slate-900/80 border-rose-500/20"
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <button
                        onClick={() => jumpToPath(c.path)}
                        className="min-w-0 text-left group"
                        title="Jump to this position"
                      >
                        <span className="block text-[10px] uppercase tracking-wide text-rose-300/60">
                          Line
                        </span>
                        <span className="font-mono text-slate-100 group-hover:text-emerald-300 break-words">
                          {c.line_san || "(Starting position)"}
                        </span>
                      </button>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          onClick={() => void toggleConflictDismiss(c)}
                          className={`px-2 py-1 rounded text-[10px] font-semibold border transition ${
                            c.dismissed
                              ? "bg-slate-800 border-slate-700 text-slate-300 hover:text-rose-200"
                              : "bg-emerald-500/10 border-emerald-500/30 text-emerald-300 hover:bg-emerald-500/20"
                          }`}
                          title={
                            c.dismissed
                              ? "Flag this position as a conflict again"
                              : "Treat these moves as intentional alternatives"
                          }
                        >
                          {c.dismissed ? "Restore" : "Mark intentional"}
                        </button>
                        <a
                          href={c.lichess_url}
                          target="_blank"
                          rel="noreferrer"
                          className="shrink-0 inline-flex items-center gap-1 px-2 py-1 rounded bg-slate-800 text-[10px] text-slate-300 hover:text-emerald-300"
                        >
                          Analysis <ExternalLink className="w-3 h-3" />
                        </a>
                      </div>
                    </div>
                    <div className="text-[10px] text-rose-200/70">
                      Moves your repertoire allows here:
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {c.moves.map((m) => (
                        <div
                          key={m.move_uci}
                          className="min-w-0 max-w-full rounded-lg bg-rose-500/10 border border-rose-500/25 px-2 py-1.5 space-y-1"
                        >
                          <div className="font-mono text-xs font-semibold text-rose-100">
                            {m.move_san}
                          </div>
                          <div className="space-y-0.5">
                            {m.sources.map((source) => (
                              <a
                                key={`${source.study_id}-${source.chapter_id}`}
                                href={source.chapter_url}
                                target="_blank"
                                rel="noreferrer"
                                className="flex items-center gap-1 min-w-0 text-[10px] text-rose-200/80 hover:text-rose-100"
                              >
                                <BookOpen className="w-2.5 h-2.5 shrink-0" />
                                <span className="truncate max-w-[240px]">
                                  {studyNames.get(source.study_id) ?? "Study"}
                                  <span className="text-rose-200/60">
                                    {" "}
                                    / {source.chapter_name}
                                  </span>
                                </span>
                                <ExternalLink className="w-2.5 h-2.5 shrink-0 opacity-70" />
                              </a>
                            ))}
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Integrated Gap Finder */}
          {gapOpen && (
            <section className="p-3.5 rounded-xl bg-sky-500/[0.07] border border-sky-500/30 space-y-2.5">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h3 className="text-xs font-semibold text-sky-300 uppercase tracking-wide flex items-center gap-1.5">
                    <Radar className="w-3.5 h-3.5" />
                    Gap Finder
                  </h3>
                  <p className="text-[11px] text-slate-400 mt-1">
                    Cumulative reach-probability scan of uncovered opponent moves in the
                    Lichess Explorer.
                  </p>
                </div>
                <button
                  onClick={() => setGapOpen(false)}
                  className="p-1 rounded-lg bg-slate-800/80 hover:bg-slate-700 text-slate-400"
                  aria-label="Close gap finder"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-2 text-[10px] text-slate-400">
                <span className="px-2 py-0.5 rounded-full bg-slate-900/70 border border-slate-800 capitalize">
                  {color}
                </span>
                <span>
                  {gapResult
                    ? `${gapResult.speeds.join("/")} · ${gapResult.ratings.join("/")}`
                    : "Explorer defaults"}
                </span>
                <button
                  onClick={() => void startGapScan()}
                  disabled={gapLoading}
                  className="ml-auto inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-sky-500/15 hover:bg-sky-500/25 border border-sky-500/35 text-sky-300 font-semibold disabled:opacity-50"
                >
                  {gapLoading ? (
                    <Loader2 className="w-3 h-3 animate-spin" />
                  ) : (
                    <Radar className="w-3 h-3" />
                  )}
                  {gapResult ? "Rescan" : "Scan"}
                </button>
              </div>

              {gapProgress && (
                <div className="text-[11px] text-sky-200/80 flex items-center gap-2">
                  <Loader2 className="w-3 h-3 animate-spin shrink-0" />
                  {gapProgress}
                </div>
              )}

              {gapResult && (
                <>
                  <div className="grid grid-cols-3 gap-2 text-center text-[11px]">
                    <div className="p-2 rounded-lg bg-slate-900/70 border border-slate-800">
                      <div className="text-slate-500">Gaps</div>
                      <div className="font-bold text-sky-300 tabular-nums">
                        {gapResult.total_gaps}
                      </div>
                    </div>
                    <div className="p-2 rounded-lg bg-slate-900/70 border border-slate-800">
                      <div className="text-slate-500">Positions</div>
                      <div className="font-bold text-slate-200 tabular-nums">
                        {gapResult.positions_scanned}
                      </div>
                    </div>
                    <div className="p-2 rounded-lg bg-slate-900/70 border border-slate-800">
                      <div className="text-slate-500">API / cache</div>
                      <div className="font-bold text-slate-200 tabular-nums">
                        {gapResult.api_calls_made}/{gapResult.cache_hits}
                      </div>
                    </div>
                  </div>
                  {gapResult.budget_exhausted && (
                    <p className="text-[10px] text-amber-300">
                      Explorer API budget reached. The result is partial.
                    </p>
                  )}
                  <div className="space-y-1.5 max-h-[360px] overflow-y-auto pr-0.5">
                    {gapResult.gaps.length === 0 ? (
                      <p className="text-xs text-slate-500">
                        No uncovered moves above the current reach threshold.
                      </p>
                    ) : (
                      gapResult.gaps.map((gap, index) => (
                        <button
                          key={`${gap.norm_fen}-${index}`}
                          onClick={() => jumpToPath(gap.path)}
                          className="w-full p-2.5 rounded-lg bg-slate-900/75 hover:bg-slate-800/90 border border-slate-800 text-left transition"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-semibold text-slate-100 truncate">
                              {gap.trigger_move_san
                                ? `${gap.ply % 2 === 1 ? `${Math.ceil(gap.ply / 2)}.` : ""} ${gap.trigger_move_san}`
                                : gap.line_san}
                            </span>
                            <span className="shrink-0 px-1.5 py-0.5 rounded bg-sky-500/15 border border-sky-500/30 text-[10px] font-bold text-sky-300 tabular-nums">
                              {gap.reach_pct}% reach
                            </span>
                          </div>
                          <div className="mt-1 text-[10px] text-slate-400 font-mono line-clamp-2">
                            {gap.line_san}
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-2 text-[10px] text-slate-500">
                            <span>{gap.move_pct}% at move</span>
                            <span>·</span>
                            <span>{gap.games_at_move.toLocaleString()} games</span>
                            {gap.chapter_name && (
                              <>
                                <span>·</span>
                                <span className="truncate max-w-[180px]">{gap.chapter_name}</span>
                              </>
                            )}
                          </div>
                        </button>
                      ))
                    )}
                  </div>
                  <a
                    href={`https://lichess.org/analysis/${gapResult.root_fen.replace(/ /g, "_")}?color=${color}`}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-[10px] text-sky-400 hover:text-sky-300"
                  >
                    Open root on Lichess <ExternalLink className="w-2.5 h-2.5" />
                  </a>
                </>
              )}
            </section>
          )}

          {/* Arrival Annotations & Transposition Badge */}
          {position && (position.arrival_comments.length > 0 || position.incoming.length > 1) && (
            <div className="p-3.5 rounded-xl bg-[#161d26] border border-slate-800 space-y-2">
              {position.incoming.length > 1 && (
                <div className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-purple-500/15 border border-purple-500/30 text-[11px] font-medium text-purple-300">
                  <GitMerge className="w-3 h-3" />
                  Transposition: reached via {position.incoming.length} move orders
                </div>
              )}
              {position.arrival_comments.map((c, i) => (
                <p key={i} className="text-xs text-slate-200 leading-relaxed">
                  {c}
                </p>
              ))}
            </div>
          )}

          {/* Repertoire Moves at Current FEN */}
          <div className="p-3.5 rounded-xl bg-[#161d26] border border-slate-800 space-y-2.5">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-400">
                Repertoire Moves {loadingPos ? "…" : ""}
              </h3>
              {position && (
                <a
                  href={position.chapters[0]?.chapter_url || position.lichess_url}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-xs text-sky-400 hover:text-sky-300"
                >
                  Open on Lichess <ExternalLink className="w-3 h-3" />
                </a>
              )}
            </div>

            {position?.is_conflict && (
              <div
                className={`p-2 rounded-lg border text-xs flex items-center justify-between gap-2 ${
                  position.is_conflict_dismissed
                    ? "bg-slate-900/70 border-slate-700 text-slate-300"
                    : "bg-rose-500/15 border-rose-500/30 text-rose-300"
                }`}
              >
                <span className="flex items-center gap-1.5">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  {position.is_conflict_dismissed
                    ? `${position.moves.length} intentional alternatives allowed here.`
                    : `Conflict: ${position.moves.length} different moves defined here.`}
                </span>
              </div>
            )}

            {position && position.moves.length > 0 ? (
              <div className="space-y-1.5">
                {position.moves.map((m) => (
                  <div
                    key={m.move_uci}
                    className="p-2.5 rounded-lg bg-slate-900/70 hover:bg-slate-800/80 border border-slate-800 transition"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <button
                        onClick={() => playUci(m.move_uci)}
                        className="flex items-center gap-2 text-left flex-1"
                      >
                        <span
                          className={`px-2 py-0.5 rounded font-mono text-xs font-bold ${
                            m.is_user_turn
                              ? "bg-emerald-500/20 text-emerald-300"
                              : "bg-amber-500/15 text-amber-300"
                          }`}
                        >
                          {m.move_san}
                        </span>
                        <span className="text-[11px] text-slate-400">
                          {m.is_user_turn ? "Your move" : "Opponent branch"}
                        </span>
                      </button>

                      <div className="flex flex-wrap gap-1 justify-end">
                        {m.sources.slice(0, 2).map((s) => (
                          <a
                            key={s.chapter_id}
                            href={s.chapter_url}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-800 text-[10px] text-slate-300 hover:text-sky-300"
                          >
                            {s.chapter_name.slice(0, 24)}
                            <ExternalLink className="w-2.5 h-2.5" />
                          </a>
                        ))}
                        {m.sources.length > 2 && (
                          <span className="text-[10px] text-slate-500">
                            +{m.sources.length - 2}
                          </span>
                        )}
                      </div>
                    </div>
                    {m.comments.length > 0 && (
                      <p className="text-xs text-slate-300 mt-1.5 pl-1 leading-relaxed">
                        {m.comments.join(" ")}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-xs text-slate-500">
                {position?.in_repertoire
                  ? "End of repertoire line (leaf position)."
                  : "Position not in your synced repertoire."}
              </p>
            )}
          </div>

          {/* Engine PV if evaluated */}
          {evalData?.best_move_san && (
            <div className="p-3 rounded-xl bg-[#161d26] border border-slate-800 text-xs flex items-center justify-between gap-2">
              <div className="truncate">
                <span className="text-sky-400 font-semibold">Best: {evalData.best_move_san}</span>
                {evalData.pv_san && (
                  <span className="text-slate-400 font-mono ml-2">{evalData.pv_san}</span>
                )}
              </div>
              <span className="text-slate-400 shrink-0 tabular-nums">{evalData.label}</span>
            </div>
          )}

          {/* Lichess Explorer Stats */}
          <div className="p-3.5 rounded-xl bg-[#161d26] border border-slate-800 space-y-2">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-400">
                Lichess Explorer
              </h3>
              {position?.explorer && (
                <span className="text-[11px] text-slate-400 tabular-nums">
                  {position.explorer.total.toLocaleString()} games
                </span>
              )}
            </div>

            {position?.explorer && position.explorer.moves.length > 0 ? (
              <div className="divide-y divide-slate-800/70">
                {position.explorer.moves.slice(0, 8).map((m) => {
                  const inRep = position.moves.some((rm) => rm.move_uci === m.uci);
                  const wPct = m.total > 0 ? (m.white / m.total) * 100 : 33;
                  const dPct = m.total > 0 ? (m.draws / m.total) * 100 : 33;
                  const bPct = Math.max(0, 100 - wPct - dPct);
                  return (
                    <button
                      key={m.uci}
                      onClick={() => playUci(m.uci)}
                      className="w-full py-2 flex items-center gap-2.5 text-xs hover:bg-slate-800/50 px-1 rounded transition"
                    >
                      <span
                        className={`w-12 text-left font-mono font-semibold ${
                          inRep ? "text-emerald-400" : "text-slate-200"
                        }`}
                      >
                        {m.san}
                      </span>
                      <span className="w-12 text-right tabular-nums text-slate-300">
                        {(m.freq * 100).toFixed(1)}%
                      </span>
                      <span className="w-16 text-right tabular-nums text-slate-500 text-[11px]">
                        {m.total.toLocaleString()}
                      </span>
                      <div className="flex-1 h-2.5 rounded-full overflow-hidden flex bg-slate-800">
                        <div className="bg-slate-200" style={{ width: `${wPct}%` }} />
                        <div className="bg-slate-500" style={{ width: `${dPct}%` }} />
                        <div className="bg-slate-900" style={{ width: `${bPct}%` }} />
                      </div>
                    </button>
                  );
                })}
              </div>
            ) : (
              <p className="text-xs text-slate-500">No Explorer games at this position.</p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
