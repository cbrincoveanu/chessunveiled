import { useEffect, useMemo, useRef, useState } from "react";
import { Chess } from "chess.js";
import {
  ArrowRight,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock3,
  Eye,
  Gauge,
  Loader2,
  LockKeyhole,
  Play,
  Puzzle as PuzzleIcon,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Trophy,
  XCircle,
  Zap,
} from "lucide-react";
import { api } from "../api";
import { ChessBoard } from "../components/ChessBoard";
import { shouldIgnoreKeyEvent } from "../keyboard";
import type {
  Color,
  PuzzleProgress,
  PuzzleResult,
  PuzzleSpeedStats,
  PuzzleSpeedTrendSlice,
  PuzzleSpeedWeeklyPoint,
  PuzzleStart,
} from "../types";

function isResult(value: PuzzleProgress | PuzzleResult): value is PuzzleResult {
  return "elapsed_ms" in value;
}

function formatSeconds(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return "—";
  return `${(ms / 1000).toFixed(1)}s`;
}

function formatPct(value: number | null | undefined): string {
  if (value === null || value === undefined) return "—";
  return `${value}%`;
}

function fullFen(fen: string): string {
  const parts = fen.trim().split(/\s+/);
  return parts.length === 4 ? `${parts.join(" ")} 0 1` : fen;
}

export function PuzzlesView() {
  const [subTab, setSubTab] = useState<"puzzles" | "stats">("puzzles");
  const [attempt, setAttempt] = useState<PuzzleStart | null>(null);
  const [result, setResult] = useState<PuzzleResult | null>(null);
  const [fen, setFen] = useState<string | null>(null);
  const [lastMove, setLastMove] = useState<[string, string] | null>(null);
  const [phase, setPhase] = useState<"idle" | "intro" | "ready" | "done">("idle");
  const [reviewPly, setReviewPly] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stats, setStats] = useState<PuzzleSpeedStats | null>(null);
  const [statsLoading, setStatsLoading] = useState(false);
  const boardSectionRef = useRef<HTMLDivElement | null>(null);

  const startPuzzle = async () => {
    setLoading(true);
    setError(null);
    setResult(null);
    setReviewPly(null);
    setLastMove(null);
    setPhase("idle");
    try {
      const started = await api.startPuzzle({ angle: "mix", difficulty: "mixed" });
      setAttempt(started);
      setFen(started.pre_fen || started.start_fen);
      setPhase("intro");
      window.requestAnimationFrame(() => {
        boardSectionRef.current?.scrollIntoView({
          behavior: "smooth",
          block: "center",
        });
      });
    } catch (err) {
      setAttempt(null);
      setFen(null);
      setPhase("idle");
      setError(err instanceof Error ? err.message : "Could not load a puzzle");
    } finally {
      setLoading(false);
    }
  };

  const playMove = async (uci: string) => {
    if (!attempt || !fen || loading || phase !== "ready") return;
    setLoading(true);
    setError(null);
    const from = uci.slice(0, 2);
    const to = uci.slice(2, 4);
    setLastMove([from, to]);
    try {
      const chess = new Chess(fullFen(fen));
      const local = chess.move({
        from,
        to,
        promotion: uci.length > 4 ? uci[4] : undefined,
      });
      if (local) setFen(chess.fen());
      const response = await api.puzzleMove(attempt.puzzle_id, attempt.attempt_token, uci);
      if (isResult(response)) {
        setResult(response);
        setAttempt(null);
        setPhase("done");
        setReviewPly(null);
        if (response.final_fen) setFen(response.final_fen);
        else if (response.start_fen) setFen(response.start_fen);
      } else {
        setFen(response.full_fen);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Puzzle move failed");
    } finally {
      setLoading(false);
    }
  };

  const reveal = async () => {
    if (!attempt) return;
    setLoading(true);
    setError(null);
    try {
      const response = await api.revealPuzzle(attempt.puzzle_id, attempt.attempt_token);
      setResult(response);
      setAttempt(null);
      setPhase("done");
      setReviewPly(response.solution_uci.length);
      if (response.final_fen) setFen(response.final_fen);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not reveal puzzle");
    } finally {
      setLoading(false);
    }
  };

  // Show the opponent's trigger move, then start the hidden clock only after
  // the board has rendered the puzzle position.
  useEffect(() => {
    if (phase !== "intro" || !attempt) return;
    let cancelled = false;
    const timers: number[] = [];
    const trigger = attempt.trigger_uci;
    const hasTrigger = Boolean(trigger && attempt.pre_fen !== attempt.start_fen);
    const revealTimer = window.setTimeout(
      () => {
        if (trigger) {
          setLastMove([trigger.slice(0, 2), trigger.slice(2, 4)]);
          if (hasTrigger) {
            setFen(attempt.start_fen);
          }
        }
        const readyTimer = window.setTimeout(
          () => {
            void api
              .puzzleReady(attempt.puzzle_id, attempt.attempt_token)
              .catch(() => null)
              .finally(() => {
                if (!cancelled) setPhase("ready");
              });
          },
          hasTrigger ? 240 : 100
        );
        timers.push(readyTimer);
      },
      hasTrigger ? 350 : 0
    );
    timers.push(revealTimer);
    return () => {
      cancelled = true;
      for (const timer of timers) window.clearTimeout(timer);
    };
  }, [phase, attempt?.attempt_token]);

  useEffect(() => {
    if (subTab !== "stats") return;
    setStatsLoading(true);
    api
      .getPuzzleSpeedStats()
      .then(setStats)
      .catch((err) => setError(err instanceof Error ? err.message : "Could not load speed stats"))
      .finally(() => setStatsLoading(false));
  }, [subTab, result]);

  useEffect(() => {
    if (subTab !== "puzzles") return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (shouldIgnoreKeyEvent(event)) return;
      if (result) {
        const total = result.solution_uci.length;
        const current = reviewPly ?? total;
        if (event.key === " " || event.key === "Enter") {
          if (loading) return;
          event.preventDefault();
          void startPuzzle();
        } else if (event.key === "ArrowLeft") {
          event.preventDefault();
          setReviewPly(Math.max(0, current - 1));
        } else if (event.key === "ArrowRight") {
          event.preventDefault();
          setReviewPly(Math.min(total, current + 1));
        } else if (event.key === "Home") {
          event.preventDefault();
          setReviewPly(0);
        } else if (event.key === "End") {
          event.preventDefault();
          setReviewPly(total);
        }
        return;
      }
      if (!attempt && !loading && (event.key === " " || event.key === "Enter")) {
        event.preventDefault();
        void startPuzzle();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [subTab, result, reviewPly, attempt, loading]);

  const orientation: Color = attempt?.user_color ?? result?.user_color ?? "white";
  const idle = !attempt && !result;
  const interactive = Boolean(
    attempt && fen && !result && phase === "ready" && !loading
  );
  const reviewPosition = useMemo(() => {
    if (!result || reviewPly === null) return null;
    try {
      const chess = new Chess(fullFen(result.start_fen));
      let movePair: [string, string] | null = null;
      const plies = Math.max(0, Math.min(reviewPly, result.solution_uci.length));
      for (let index = 0; index < plies; index += 1) {
        const uci = result.solution_uci[index];
        const move = chess.move({
          from: uci.slice(0, 2),
          to: uci.slice(2, 4),
          promotion: uci.length > 4 ? uci[4] : undefined,
        });
        if (!move) break;
        movePair = [uci.slice(0, 2), uci.slice(2, 4)];
      }
      return { fen: chess.fen(), lastMove: movePair };
    } catch {
      return { fen: fullFen(result.start_fen), lastMove: null };
    }
  }, [result, reviewPly]);
  const boardFen =
    reviewPosition?.fen ??
    fen ??
    "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
  const boardLastMove = reviewPosition ? reviewPosition.lastMove : lastMove;
  const userColorLabel = attempt?.user_color === "black" ? "Black" : "White";

  const celebration = useMemo(() => {
    if (!result?.solved) return null;
    if (result.status === "mastered") {
      return `Mastered! Next review in ${result.interval_days} days.`;
    }
    if (result.first_sight) {
      return "Added to your review queue.";
    }
    if (result.is_fast && result.fast_streak === 2) {
      return `Two fast solves — next review in ${result.interval_days} days.`;
    }
    if (result.is_fast) {
      return "Fast solve — streak alive.";
    }
    return null;
  }, [result]);

  return (
    <div className="max-w-6xl mx-auto px-2 sm:px-4 pt-2 pb-24 md:py-5 space-y-2.5 sm:space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-base sm:text-lg font-bold text-slate-100 flex items-center gap-2">
            <PuzzleIcon className="w-4 h-4 sm:w-5 sm:h-5 text-emerald-400" />
            Tactics
          </h1>
          <p className="hidden sm:block text-xs text-slate-400 mt-0.5">
            Fast solves graduate to longer intervals. Clock and rating stay hidden until reveal.
          </p>
        </div>
        <div className="inline-flex rounded-xl bg-[#161d26] border border-slate-800 p-1">
          <button
            onClick={() => setSubTab("puzzles")}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold ${
              subTab === "puzzles"
                ? "bg-emerald-500/20 text-emerald-300"
                : "text-slate-400 hover:text-slate-200"
            }`}
          >
            <Zap className="w-3.5 h-3.5" />
            Solve
          </button>
          <button
            onClick={() => setSubTab("stats")}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold ${
              subTab === "stats"
                ? "bg-emerald-500/20 text-emerald-300"
                : "text-slate-400 hover:text-slate-200"
            }`}
          >
            <Gauge className="w-3.5 h-3.5" />
            Speed Stats
          </button>
        </div>
      </div>

      {error && (
        <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-300">
          {error}
        </div>
      )}

      {subTab === "puzzles" ? (
        <div className="grid grid-cols-1 md:grid-cols-[minmax(0,400px)_minmax(0,1fr)] lg:grid-cols-[minmax(0,480px)_minmax(0,1fr)] gap-3 sm:gap-4 items-start">
          <div className="space-y-2 min-w-0">
            {(attempt || result) && (
            <div className="board-frame flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 flex-wrap">
                {attempt && (
                  <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                    {attempt.first_sight ? "First sight" : `Repeat #${attempt.attempt_no}`}
                  </span>
                )}
                {result && (
                  <span
                    className={`px-2 py-0.5 rounded-full text-[11px] font-semibold border ${
                      result.solved
                        ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/30"
                        : "bg-rose-500/15 text-rose-300 border-rose-500/30"
                    }`}
                  >
                    {result.solved
                      ? result.is_fast
                        ? "Solved · fast"
                        : "Solved"
                      : result.played_uci
                      ? "Missed"
                      : "Revealed"}
                  </span>
                )}
                {attempt && (
                  <span className="inline-flex items-center gap-1 text-[11px] text-slate-400">
                    <LockKeyhole className="w-3 h-3" />
                    {phase === "ready" ? `${userColorLabel} to move` : "Last move…"}
                  </span>
                )}
              </div>
              {attempt && phase === "ready" && (
                <button
                  onClick={() => void reveal()}
                  disabled={loading}
                  className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-[11px] text-slate-300"
                >
                  <Eye className="w-3.5 h-3.5" />
                  Reveal
                </button>
              )}
              {result && (
                <span className="text-[11px] text-slate-400 tabular-nums">
                  {formatSeconds(result.elapsed_ms)} / {formatSeconds(result.target_ms)}
                </span>
              )}
            </div>
            )}

            <div ref={boardSectionRef} className="relative board-frame">
              <div className={idle ? "opacity-40 grayscale" : ""}>
                <ChessBoard
                  key={attempt?.puzzle_id ?? "idle"}
                  fen={boardFen}
                  orientation={orientation}
                  interactive={interactive}
                  movableColor={attempt?.user_color ?? "none"}
                  lastMove={boardLastMove}
                  onMove={(uci) => void playMove(uci)}
                />
              </div>
              {idle && (
                <button
                  onClick={() => void startPuzzle()}
                  disabled={loading}
                  className="absolute inset-0 z-20 rounded-lg bg-slate-950/70 backdrop-blur-[2px] flex flex-col items-center justify-center gap-2 px-5 text-center transition hover:bg-slate-950/60 disabled:opacity-80"
                  aria-label="Start a tactics puzzle"
                >
                  <span className="w-14 h-14 sm:w-16 sm:h-16 rounded-2xl bg-emerald-500/15 border border-emerald-500/40 flex items-center justify-center">
                    {loading ? (
                      <Loader2 className="w-7 h-7 sm:w-8 sm:h-8 text-emerald-300 animate-spin" />
                    ) : (
                      <PuzzleIcon className="w-7 h-7 sm:w-8 sm:h-8 text-emerald-300" />
                    )}
                  </span>
                  <span className="text-base sm:text-lg font-bold text-slate-100">
                    {loading ? "Finding a puzzle…" : "Tap to start"}
                  </span>
                  <span className="text-[11px] text-slate-400 max-w-[250px]">
                    {loading
                      ? "Calibrating to your puzzle rating."
                      : "The timer starts after the opponent’s last move appears."}
                  </span>
                  {!loading && (
                    <span className="mt-0.5 inline-flex items-center gap-1.5 px-4 py-1.5 sm:py-2 rounded-lg bg-emerald-500 text-slate-950 text-xs font-bold">
                      <Play className="w-3.5 h-3.5" />
                      Start
                    </span>
                  )}
                </button>
              )}
            </div>

            {attempt && (
              <div className="board-frame px-3 py-2 rounded-xl bg-[#161d26] border border-slate-800 text-xs flex items-center gap-2">
                <Clock3 className="w-4 h-4 text-sky-400 shrink-0" />
                <span className="font-semibold text-slate-200">
                  Find the best move for {userColorLabel}.
                </span>
                <span className="ml-auto text-[11px] text-slate-500">
                  {phase === "ready" ? "Clock hidden" : "Showing last move"}
                </span>
              </div>
            )}
          </div>

          <div className="space-y-3 min-w-0">
            {result ? (
              <>
                <div
                  className={`p-2.5 sm:p-3 rounded-xl border space-y-2 ${
                    result.solved
                      ? "bg-emerald-500/10 border-emerald-500/35"
                      : "bg-rose-500/10 border-rose-500/35"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 text-xs font-semibold text-slate-100">
                    <span className="flex items-center gap-1.5">
                      {result.solved ? (
                        <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                      ) : (
                        <XCircle className="w-4 h-4 text-rose-400 shrink-0" />
                      )}
                      {result.solved
                        ? result.is_fast
                          ? "Solved fast!"
                          : "Solved!"
                        : result.played_uci
                        ? "Not solved"
                        : "Solution shown"}
                    </span>
                    <span className="text-[11px] font-normal text-slate-300 tabular-nums">
                      Puzzle {result.rating ?? "—"}
                    </span>
                  </div>
                  {result.alternate_mate && (
                    <p className="text-[11px] text-emerald-200/80">
                      Alternate checkmate accepted. Official line below.
                    </p>
                  )}
                  {celebration && (
                    <div className="flex items-center gap-1.5 rounded-lg bg-amber-500/15 border border-amber-500/30 px-2 py-1.5">
                      <Sparkles className="w-3.5 h-3.5 text-amber-300 shrink-0" />
                      <span className="text-[11px] font-semibold text-amber-200">
                        {celebration}
                      </span>
                    </div>
                  )}
                  <SolutionReview
                    result={result}
                    reviewPly={reviewPly}
                    onSelect={(ply) => {
                      setReviewPly(ply);
                      boardSectionRef.current?.scrollIntoView({
                        behavior: "smooth",
                        block: "nearest",
                      });
                    }}
                  />
                  <button
                    onClick={() => void startPuzzle()}
                    disabled={loading}
                    className="w-full py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-xs sm:text-sm flex items-center justify-center gap-2 disabled:opacity-60"
                  >
                    <RefreshCw className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
                    {loading ? "Loading…" : "Next puzzle"}
                    <kbd className="hidden md:inline px-1.5 py-0.5 rounded bg-slate-950/20 text-[10px] font-mono">
                      Space
                    </kbd>
                  </button>
                </div>

                <section className="p-3.5 sm:p-4 rounded-xl bg-[#161d26] border border-slate-800 space-y-3">
                  <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-2 gap-2 text-center">
                    <div className="p-2 rounded-lg bg-slate-900/70 border border-slate-800">
                      <div className="text-[10px] uppercase text-slate-500">Your time</div>
                      <div className="text-sm font-bold text-slate-100 tabular-nums">
                        {formatSeconds(result.elapsed_ms)}
                      </div>
                    </div>
                    <div className="p-2 rounded-lg bg-slate-900/70 border border-slate-800">
                      <div className="text-[10px] uppercase text-slate-500">Target</div>
                      <div className="text-sm font-bold text-sky-300 tabular-nums">
                        {formatSeconds(result.target_ms)}
                      </div>
                    </div>
                    <div className="p-2 rounded-lg bg-slate-900/70 border border-slate-800">
                      <div className="text-[10px] uppercase text-slate-500">Puzzle rating</div>
                      <div className="text-sm font-bold text-slate-100 tabular-nums">
                        {result.rating ?? "—"}
                      </div>
                    </div>
                    <div className="p-2 rounded-lg bg-slate-900/70 border border-slate-800">
                      <div className="text-[10px] uppercase text-slate-500">
                        Your Lichess rating
                      </div>
                      <div className="text-sm font-bold text-emerald-300 tabular-nums">
                        {result.user_puzzle_rating}
                        {result.lichess_rating_diff !== null && (
                          <span
                            className={`ml-1 text-[10px] font-semibold ${
                              result.lichess_rating_diff >= 0
                                ? "text-emerald-400"
                                : "text-rose-400"
                            }`}
                          >
                            ({result.lichess_rating_diff > 0 ? "+" : ""}
                            {result.lichess_rating_diff})
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  {result.themes.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {result.themes.map((theme) => (
                        <span
                          key={theme}
                          className="px-2 py-0.5 rounded-full bg-slate-800 border border-slate-700 text-[10px] text-slate-300"
                        >
                          {theme}
                        </span>
                      ))}
                    </div>
                  )}

                  <div className="text-[11px] text-slate-400 flex flex-wrap gap-x-3 gap-y-1">
                    <span>
                      Next review: <strong className="text-slate-200">{result.interval_days}d</strong>
                    </span>
                    <span>
                      Fast streak: <strong className="text-slate-200">{result.fast_streak}</strong>
                    </span>
                    <span className="capitalize">
                      Status: <strong className="text-slate-200">{result.status}</strong>
                    </span>
                    {result.synced_to_lichess && (
                      <span className="text-emerald-400">Synced to Lichess</span>
                    )}
                  </div>

                  {result.game_url && (
                    <a
                      href={result.game_url}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-[11px] text-sky-400 hover:text-sky-300"
                    >
                      View original game <ArrowRight className="w-3 h-3" />
                    </a>
                  )}
                </section>
              </>
            ) : (
              <section className="p-4 rounded-xl bg-[#161d26] border border-slate-800 space-y-2">
                <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
                  <Trophy className="w-4 h-4 text-amber-400" />
                  How graduation works
                </div>
                <ol className="text-xs text-slate-400 space-y-1.5 list-decimal list-inside">
                  <li>Solve fast once to schedule a 4-day retry.</li>
                  <li>Two fast solves schedule a 12-day confirmation check.</li>
                  <li>A fast confirmation graduates the puzzle to 35 days.</li>
                  <li>Every fast review after that doubles the interval.</li>
                  <li>Slow or missed attempts reset the streak to 2 days.</li>
                </ol>
                <p className="text-[11px] text-slate-500 pt-1">
                  Puzzles are blended around your Lichess rating — mostly brisk pattern drills,
                  with a few warm-ups and occasional stretch tactics.
                </p>
              </section>
            )}
          </div>
        </div>
      ) : (
        <SpeedStatsPanel stats={stats} loading={statsLoading} />
      )}
    </div>
  );
}

function SolutionReview({
  result,
  reviewPly,
  onSelect,
}: {
  result: PuzzleResult;
  reviewPly: number | null;
  onSelect: (ply: number) => void;
}) {
  const moves = useMemo(
    () =>
      result.solution_san.map((san, index) => ({
        san,
        label: `${Math.floor(index / 2) + 1}${index % 2 === 0 ? "." : "..."}`,
      })),
    [result]
  );
  const total = result.solution_uci.length;
  const current = reviewPly ?? total;
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <div className="text-[10px] uppercase tracking-wide text-slate-400">
          Solution
        </div>
        <div className="flex items-center gap-1">
          <button
            onClick={() => onSelect(0)}
            title="Start position"
            className="p-1 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-300"
          >
            <RotateCcw className="w-3 h-3" />
          </button>
          <button
            onClick={() => onSelect(Math.max(0, current - 1))}
            title="Previous move"
            disabled={current === 0}
            className="p-1 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-300 disabled:opacity-40"
          >
            <ChevronLeft className="w-3 h-3" />
          </button>
          <button
            onClick={() => onSelect(Math.min(total, current + 1))}
            title="Next move"
            disabled={current === total}
            className="p-1 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-300 disabled:opacity-40"
          >
            <ChevronRight className="w-3 h-3" />
          </button>
          <button
            onClick={() => onSelect(total)}
            className="px-1.5 py-0.5 rounded bg-slate-800 hover:bg-slate-700 border border-slate-700 text-[10px] text-slate-300"
          >
            End
          </button>
        </div>
      </div>
      <div className="flex flex-wrap gap-1">
        {moves.map((move, index) => {
          const ply = index + 1;
          const active = reviewPly === ply;
          return (
            <button
              key={`${move.san}-${index}`}
              onClick={() => onSelect(ply)}
              className={`whitespace-nowrap rounded px-1.5 py-0.5 text-[11px] sm:text-xs font-mono transition ${
                active
                  ? "bg-emerald-500/25 text-emerald-200 border border-emerald-500/40"
                  : "bg-slate-800/80 text-slate-200 border border-slate-700 hover:bg-slate-700"
              }`}
              title={`Show position after ${move.san}`}
            >
              <span className="text-slate-500">{move.label}</span> {move.san}
            </button>
          );
        })}
      </div>
    </div>
  );
}

const BAND_ORDER = ["<1200", "1200-1599", "1600-1999", "2000-2399", "2400+"];
const MIN_TREND_SAMPLES = 8;

function formatRelativeTime(iso: string): string {
  const then = Date.parse(iso);
  if (!Number.isFinite(then)) return "";
  const seconds = Math.max(0, Math.round((Date.now() - then) / 1000));
  if (seconds < 60) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days < 30) return `${days}d ago`;
  return new Date(then).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function msToPerMin(ms: number | null): number | null {
  if (ms === null || ms <= 0) return null;
  return 60000 / ms;
}

function SpeedStatsPanel({
  stats,
  loading,
}: {
  stats: PuzzleSpeedStats | null;
  loading: boolean;
}) {
  const [trendMode, setTrendMode] = useState<"speed" | "accuracy" | "fast" | "volume">("speed");
  const [selectedBand, setSelectedBand] = useState<string | null>(null);

  const availableBands = useMemo(() => {
    if (!stats) return [];
    const seen = new Set<string>();
    for (const band of stats.bands) seen.add(band.bucket);
    for (const week of stats.weekly_trend ?? []) {
      for (const bucket of Object.keys(week.by_band)) seen.add(bucket);
    }
    return BAND_ORDER.filter((b) => seen.has(b));
  }, [stats]);

  const defaultBand = useMemo(() => {
    if (!stats || availableBands.length === 0) return "all";
    let best = availableBands[0];
    let bestCount = -1;
    for (const bucket of availableBands) {
      let count = 0;
      for (const week of stats.weekly_trend ?? []) {
        const slice = week.by_band[bucket];
        if (slice) count += slice.first_attempts + slice.repeat_attempts;
      }
      if (count > bestCount) {
        bestCount = count;
        best = bucket;
      }
    }
    return best;
  }, [stats, availableBands]);

  const activeBand =
    selectedBand && (selectedBand === "all" || availableBands.includes(selectedBand))
      ? selectedBand
      : defaultBand;

  if (loading && !stats) {
    return (
      <div className="p-6 rounded-xl bg-[#161d26] border border-slate-800 text-sm text-slate-400 animate-pulse">
        Loading speed stats…
      </div>
    );
  }
  if (!stats) {
    return (
      <div className="p-6 rounded-xl bg-[#161d26] border border-slate-800 text-sm text-slate-400">
        Solve a few puzzles to unlock your speed stats.
      </div>
    );
  }

  const totals = stats.totals;
  const allBandWeeks = (stats.weekly_trend ?? [])
    .map((week: PuzzleSpeedWeeklyPoint) => {
      const slice: PuzzleSpeedTrendSlice | undefined =
        activeBand === "all" ? week.overall : week.by_band[activeBand];
      if (!slice || (slice.first_attempts === 0 && slice.repeat_attempts === 0)) {
        return null;
      }
      return { week_start: week.week_start, label: week.label, ...slice };
    })
    .filter(
      (item): item is { week_start: string; label: string } & PuzzleSpeedTrendSlice =>
        item !== null
    );
  const qualifiedWeeks = allBandWeeks.filter(
    (week) =>
      week.first_attempts >= MIN_TREND_SAMPLES ||
      week.repeat_attempts >= MIN_TREND_SAMPLES
  );
  const trendPoints = trendMode === "volume" ? allBandWeeks : qualifiedWeeks;
  const hiddenWeekCount =
    trendMode === "volume" ? 0 : allBandWeeks.length - qualifiedWeeks.length;

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2">
        <StatCard
          label="Last 14 days"
          value={`${totals.attempts_last_14} tries`}
          detail={`${totals.first_sight_attempts} first · ${totals.repeat_attempts} repeat`}
        />
        <StatCard
          label="Accuracy (14d)"
          value={formatPct(totals.accuracy_last_14)}
          detail={`First ${formatPct(totals.first_accuracy_last_14)} · Repeat ${formatPct(
            totals.repeat_accuracy_last_14
          )}`}
        />
        <StatCard
          label="Median time (14d)"
          value={formatSeconds(totals.median_ms_last_14)}
          detail={`First ${formatSeconds(totals.first_median_ms_last_14)} · Repeat ${formatSeconds(
            totals.repeat_median_ms_last_14
          )}`}
          tone="amber"
        />
        <StatCard
          label="Review queue"
          value={`${totals.due} due`}
          detail={`${totals.confirming} confirming · ${totals.mastered} mastered`}
          tone="emerald"
        />
      </div>

      <div className="p-3 rounded-xl bg-[#161d26] border border-slate-800 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
          <span className="font-semibold uppercase tracking-wide text-slate-400">
            vs prior 14 days
          </span>
          <span
            title="Wrong move played in under 35% of target time (min 1.5s)"
            className="text-amber-300/90 tabular-nums"
          >
            Impulsive misses: {totals.impulsive_misses} ({formatPct(totals.impulsive_rate)})
          </span>
        </div>
        {stats.deltas.has_previous_period ? (
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <DeltaCard label="Accuracy" value={stats.deltas.accuracy_pct} suffix="pp" />
            <DeltaCard
              label="Median time"
              value={
                stats.deltas.median_ms !== null
                  ? Number((stats.deltas.median_ms / 1000).toFixed(1))
                  : null
              }
              suffix="s"
              invert
            />
            <DeltaCard label="Volume" value={stats.deltas.attempts} suffix="tries" />
          </div>
        ) : (
          <p className="text-xs text-slate-500">
            Period-over-period comparisons unlock once you have more than 14 days of history.
          </p>
        )}
      </div>

      <section className="p-4 rounded-xl bg-[#161d26] border border-slate-800 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-slate-100">Weekly trend</h3>
            <p className="text-[11px] text-slate-500 mt-0.5">
              {trendMode === "volume"
                ? `Attempts per week in ${
                    activeBand === "all" ? "all rating bands" : activeBand
                  } (first sight + repeats).`
                : trendMode === "speed"
                ? activeBand === "all"
                  ? `All rating bands combined · median puzzles/min & IQR (higher is faster, n ≥ ${MIN_TREND_SAMPLES}).`
                  : `Comparing ${activeBand} puzzles · median puzzles/min & IQR (higher is faster, n ≥ ${MIN_TREND_SAMPLES}).`
                : trendMode === "fast"
                ? activeBand === "all"
                  ? `All rating bands combined · % solved right & within baseline target (n ≥ ${MIN_TREND_SAMPLES}).`
                  : `Comparing ${activeBand} puzzles · % solved right & within baseline target (n ≥ ${MIN_TREND_SAMPLES}).`
                : activeBand === "all"
                ? `All rating bands combined · accuracy (n ≥ ${MIN_TREND_SAMPLES}).`
                : `Comparing ${activeBand} puzzles · accuracy (n ≥ ${MIN_TREND_SAMPLES}).`}
            </p>
          </div>
          <div className="inline-flex flex-wrap rounded-lg bg-slate-900 border border-slate-800 p-0.5 text-[11px]">
            <button
              onClick={() => setTrendMode("speed")}
              className={`px-2.5 py-1 rounded-md font-semibold ${
                trendMode === "speed"
                  ? "bg-emerald-500/20 text-emerald-300"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              Speed (/min)
            </button>
            <button
              onClick={() => setTrendMode("accuracy")}
              className={`px-2.5 py-1 rounded-md font-semibold ${
                trendMode === "accuracy"
                  ? "bg-emerald-500/20 text-emerald-300"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              Accuracy (%)
            </button>
            <button
              onClick={() => setTrendMode("fast")}
              className={`px-2.5 py-1 rounded-md font-semibold ${
                trendMode === "fast"
                  ? "bg-emerald-500/20 text-emerald-300"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              Fast &amp; right (%)
            </button>
            <button
              onClick={() => setTrendMode("volume")}
              className={`px-2.5 py-1 rounded-md font-semibold ${
                trendMode === "volume"
                  ? "bg-emerald-500/20 text-emerald-300"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              Volume
            </button>
          </div>
        </div>
        {availableBands.length > 0 && (
          <div className="flex flex-wrap gap-1.5 text-[11px]">
            {availableBands.map((bucket) => (
              <button
                key={bucket}
                onClick={() => setSelectedBand(bucket)}
                className={`px-2.5 py-1 rounded-lg border font-mono transition ${
                  activeBand === bucket
                    ? "bg-sky-500/20 border-sky-500/40 text-sky-300 font-semibold"
                    : "bg-slate-900/70 border-slate-800 text-slate-400 hover:text-slate-200"
                }`}
              >
                {bucket}
              </button>
            ))}
            <button
              onClick={() => setSelectedBand("all")}
              className={`px-2.5 py-1 rounded-lg border transition ${
                activeBand === "all"
                  ? "bg-sky-500/20 border-sky-500/40 text-sky-300 font-semibold"
                  : "bg-slate-900/70 border-slate-800 text-slate-400 hover:text-slate-200"
              }`}
            >
              All bands
            </button>
          </div>
        )}
        <WeeklyTrendChart
          points={trendPoints}
          hiddenWeekCount={hiddenWeekCount}
          mode={trendMode}
          bandLabel={activeBand}
        />
      </section>

      <section className="p-4 rounded-xl bg-[#161d26] border border-slate-800 space-y-3">
        <div>
          <h3 className="text-sm font-semibold text-slate-100">
            First sight vs repeat speedup
          </h3>
          <p className="text-[11px] text-slate-500 mt-0.5">
            Median solve time and accuracy over the last 28 days, by 400-point rating band.
          </p>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs min-w-[600px]">
            <thead>
              <tr className="text-left text-[10px] uppercase tracking-wide text-slate-500 border-b border-slate-800">
                <th className="py-2">Rating</th>
                <th className="py-2 text-right">First</th>
                <th className="py-2 text-right">First acc</th>
                <th className="py-2 text-right">First med</th>
                <th className="py-2 text-right">Repeat</th>
                <th className="py-2 text-right">Repeat acc</th>
                <th className="py-2 text-right">Repeat med</th>
                <th className="py-2 text-right">Speedup</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {stats.bands.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-4 text-center text-slate-500">
                    No rated first-sight attempts yet.
                  </td>
                </tr>
              ) : (
                stats.bands.map((band) => (
                  <tr key={band.bucket} className="text-slate-300">
                    <td className="py-2 font-mono">{band.bucket}</td>
                    <td className="py-2 text-right tabular-nums">{band.first_attempts}</td>
                    <td className="py-2 text-right tabular-nums">
                      {formatPct(band.first_accuracy)}
                    </td>
                    <td className="py-2 text-right tabular-nums">
                      {formatSeconds(band.first_median_ms)}
                    </td>
                    <td className="py-2 text-right tabular-nums">{band.repeat_attempts}</td>
                    <td className="py-2 text-right tabular-nums">
                      {formatPct(band.repeat_accuracy)}
                    </td>
                    <td className="py-2 text-right tabular-nums">
                      {formatSeconds(band.repeat_median_ms)}
                    </td>
                    <td
                      className={`py-2 text-right tabular-nums font-semibold ${
                        band.compression_pct === null
                          ? "text-slate-500"
                          : band.compression_pct > 0
                          ? "text-emerald-300"
                          : band.compression_pct < 0
                          ? "text-rose-300"
                          : "text-slate-400"
                      }`}
                    >
                      {band.compression_pct === null
                        ? "—"
                        : `${band.compression_pct > 0 ? "+" : ""}${band.compression_pct}%`}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      <section className="p-4 rounded-xl bg-[#161d26] border border-slate-800 space-y-3">
        <div>
          <h3 className="text-sm font-semibold text-slate-100">Recent puzzle tries</h3>
          <p className="text-[11px] text-slate-500 mt-0.5">
            Your last {stats.recent_attempts.length} attempts with timing, result, and current review status.
          </p>
        </div>
        {stats.recent_attempts.length === 0 ? (
          <p className="text-xs text-slate-500">No puzzle attempts yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs min-w-[620px]">
              <thead>
                <tr className="text-left text-[10px] uppercase tracking-wide text-slate-500 border-b border-slate-800">
                  <th className="py-2">When</th>
                  <th className="py-2">Try</th>
                  <th className="py-2 text-right">Rating</th>
                  <th className="py-2 text-right">Time</th>
                  <th className="py-2">Result</th>
                  <th className="py-2">Status</th>
                  <th className="py-2 text-right">Game</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {stats.recent_attempts.map((item) => (
                  <tr key={item.id} className="text-slate-300">
                    <td
                      className="py-2 text-slate-400 whitespace-nowrap"
                      title={new Date(item.created_at).toLocaleString()}
                    >
                      {formatRelativeTime(item.created_at)}
                    </td>
                    <td className="py-2 whitespace-nowrap">
                      <span
                        className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                          item.is_first_sight
                            ? "bg-sky-500/15 text-sky-300"
                            : "bg-slate-800 text-slate-300"
                        }`}
                      >
                        {item.is_first_sight ? "First" : `Repeat #${item.attempt_no}`}
                      </span>
                    </td>
                    <td className="py-2 text-right font-mono tabular-nums whitespace-nowrap">
                      {item.puzzle_rating ?? "—"}
                      {item.lichess_rating_diff !== null && (
                        <span
                          className={`ml-1 text-[10px] font-semibold ${
                            item.lichess_rating_diff >= 0
                              ? "text-emerald-400"
                              : "text-rose-400"
                          }`}
                        >
                          ({item.lichess_rating_diff > 0 ? "+" : ""}
                          {item.lichess_rating_diff})
                        </span>
                      )}
                    </td>
                    <td
                      className="py-2 text-right tabular-nums whitespace-nowrap"
                      title={`Baseline fast target: ≤ ${formatSeconds(item.baseline_fast_ms)}`}
                    >
                      {formatSeconds(item.elapsed_ms)}
                    </td>
                    <td className="py-2 whitespace-nowrap">
                      {item.solved ? (
                        <span
                          className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                            item.is_fast
                              ? "bg-emerald-500/15 text-emerald-300"
                              : "bg-sky-500/15 text-sky-300"
                          }`}
                        >
                          <CheckCircle2 className="w-3 h-3" />
                          {item.is_fast ? "Fast" : "Solved"}
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold bg-rose-500/15 text-rose-300">
                          <XCircle className="w-3 h-3" />
                          {item.impulsive_fail ? "Missed · impulsive" : "Missed"}
                        </span>
                      )}
                    </td>
                    <td className="py-2 whitespace-nowrap">
                      {item.status && item.is_latest_for_puzzle ? (
                        item.status === "mastered" ? (
                          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold bg-amber-500/15 text-amber-300 border border-amber-500/30">
                            <Sparkles className="w-3 h-3" />
                            Mastered · {item.interval_days}d
                          </span>
                        ) : item.status === "confirming" ? (
                          <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-semibold bg-sky-500/15 text-sky-300 border border-sky-500/30">
                            Confirming · {item.interval_days}d
                          </span>
                        ) : (
                          <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-semibold bg-slate-800 text-slate-300 border border-slate-700">
                            Learning · {item.interval_days}d
                          </span>
                        )
                      ) : item.status ? (
                        <span className="text-[11px] text-slate-500">
                          now {item.status}
                        </span>
                      ) : (
                        <span className="text-[11px] text-slate-500">—</span>
                      )}
                    </td>
                    <td className="py-2 text-right whitespace-nowrap">
                      {item.game_url ? (
                        <a
                          href={item.game_url}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-[11px] text-sky-400 hover:text-sky-300"
                          title={`View original Lichess game for puzzle ${item.puzzle_id}`}
                        >
                          Open <ArrowRight className="w-3 h-3" />
                        </a>
                      ) : (
                        <span className="text-[11px] text-slate-500 font-mono">
                          {item.puzzle_id}
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}

function WeeklyTrendChart({
  points,
  hiddenWeekCount,
  mode,
  bandLabel,
}: {
  points: Array<{ week_start: string; label: string } & PuzzleSpeedTrendSlice>;
  hiddenWeekCount: number;
  mode: "speed" | "accuracy" | "fast" | "volume";
  bandLabel: string;
}) {
  if (points.length === 0) {
    return (
      <p className="text-xs text-slate-500">
        {hiddenWeekCount > 0
          ? `No week has at least ${MIN_TREND_SAMPLES} attempts in this band yet (${hiddenWeekCount} smaller week${hiddenWeekCount === 1 ? "" : "s"} hidden).`
          : "No attempts in this rating band yet."}
      </p>
    );
  }

  const width = Math.max(640, points.length * 64);
  const height = 172;
  const padLeft = 46;
  const padRight = 22;
  const padTop = 20;
  const padBottom = 30;
  const innerW = width - padLeft - padRight;
  const innerH = height - padTop - padBottom;
  const scope = bandLabel === "all" ? "all bands" : bandLabel;

  if (mode === "volume") {
    const totals = points.map((p) => p.first_attempts + p.repeat_attempts);
    const maxTotal = Math.max(4, Math.ceil((Math.max(1, ...totals) * 1.15) / 2) * 2);
    const yFor = (val: number) =>
      padTop + innerH - (Math.max(0, Math.min(maxTotal, val)) / maxTotal) * innerH;
    const slotW = innerW / points.length;
    const barW = Math.min(38, Math.max(16, slotW * 0.52));
    const gridTicks = [0, Math.round(maxTotal / 2), maxTotal];

    return (
      <div className="space-y-2">
        <div className="overflow-x-auto">
          <svg
            viewBox={`0 0 ${width} ${height}`}
            className="w-full h-auto"
            style={{ minWidth: `${Math.min(width, Math.max(320, points.length * 52))}px` }}
            role="img"
            aria-label={`Weekly puzzle volume for ${scope}`}
          >
            {gridTicks.map((tick) => {
              const y = yFor(tick);
              return (
                <g key={tick}>
                  <line
                    x1={padLeft}
                    x2={width - padRight}
                    y1={y}
                    y2={y}
                    stroke="rgba(148,163,184,0.16)"
                    strokeDasharray="3 3"
                  />
                  <text
                    x={padLeft - 6}
                    y={y + 3}
                    textAnchor="end"
                    className="fill-slate-500 text-[10px]"
                  >
                    {tick}
                  </text>
                </g>
              );
            })}
            {points.map((point, idx) => {
              const cx = padLeft + (idx + 0.5) * slotW;
              const x = cx - barW / 2;
              const total = point.first_attempts + point.repeat_attempts;
              const firstH = (point.first_attempts / maxTotal) * innerH;
              const repeatH = (point.repeat_attempts / maxTotal) * innerH;
              const baseY = padTop + innerH;
              return (
                <g key={point.week_start}>
                  <title>
                    {`Week of ${point.label} · ${scope}: ${total} tries (${point.first_attempts} first sight, ${point.repeat_attempts} repeats)`}
                  </title>
                  {point.first_attempts > 0 && (
                    <rect
                      x={x}
                      y={baseY - firstH}
                      width={barW}
                      height={firstH}
                      rx={point.repeat_attempts === 0 ? 3 : 0}
                      className="fill-sky-400/85"
                    />
                  )}
                  {point.repeat_attempts > 0 && (
                    <rect
                      x={x}
                      y={baseY - firstH - repeatH}
                      width={barW}
                      height={repeatH}
                      rx={3}
                      className="fill-emerald-400/85"
                    />
                  )}
                  <text
                    x={cx}
                    y={Math.max(12, baseY - firstH - repeatH - 4)}
                    textAnchor="middle"
                    className="fill-slate-300 text-[10px] tabular-nums"
                  >
                    {total}
                  </text>
                  <text
                    x={cx}
                    y={height - 10}
                    textAnchor="middle"
                    className="fill-slate-400 text-[10px]"
                  >
                    {point.label}
                  </text>
                </g>
              );
            })}
          </svg>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
          <div className="flex flex-wrap items-center gap-3">
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-sm bg-sky-400/85" />
              First sight
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-sm bg-emerald-400/85" />
              Repeats
            </span>
          </div>
          <span className="text-slate-500">All active weeks shown.</span>
        </div>
      </div>
    );
  }

  const firstValues = points.map((p) => {
    if (p.first_attempts < MIN_TREND_SAMPLES) return null;
    if (mode === "speed") return msToPerMin(p.first_median_ms);
    if (mode === "fast") return p.first_fast_rate;
    return p.first_accuracy;
  });
  const repeatValues = points.map((p) => {
    if (p.repeat_attempts < MIN_TREND_SAMPLES) return null;
    if (mode === "speed") return msToPerMin(p.repeat_median_ms);
    if (mode === "fast") return p.repeat_fast_rate;
    return p.repeat_accuracy;
  });
  // Strictly decreasing transform: faster q1_ms becomes the upper pace bound,
  // and slower q3_ms becomes the lower pace bound.
  const firstIqrs = points.map((p) => {
    if (mode !== "speed" || p.first_attempts < MIN_TREND_SAMPLES) return null;
    const low = msToPerMin(p.first_q3_ms);
    const high = msToPerMin(p.first_q1_ms);
    return low !== null && high !== null ? ([low, high] as const) : null;
  });
  const repeatIqrs = points.map((p) => {
    if (mode !== "speed" || p.repeat_attempts < MIN_TREND_SAMPLES) return null;
    const low = msToPerMin(p.repeat_q3_ms);
    const high = msToPerMin(p.repeat_q1_ms);
    return low !== null && high !== null ? ([low, high] as const) : null;
  });

  const numeric = [
    ...firstValues,
    ...repeatValues,
    ...firstIqrs.map((r) => (r ? r[1] : null)),
    ...repeatIqrs.map((r) => (r ? r[1] : null)),
  ].filter((v): v is number => v !== null && Number.isFinite(v));
  const maxY =
    mode === "accuracy" || mode === "fast"
      ? 100
      : Math.max(1, Math.ceil(Math.max(0.5, ...numeric) * 1.15 * 2) / 2);

  const xFor = (idx: number) =>
    points.length === 1 ? padLeft + innerW / 2 : padLeft + (idx / (points.length - 1)) * innerW;
  const yFor = (val: number) => padTop + innerH - (Math.max(0, Math.min(maxY, val)) / maxY) * innerH;

  const polyline = (vals: Array<number | null>) => {
    const coords: string[] = [];
    vals.forEach((v, idx) => {
      if (v !== null) coords.push(`${xFor(idx).toFixed(1)},${yFor(v).toFixed(1)}`);
    });
    return coords.join(" ");
  };

  const gridTicks = [0, maxY / 2, maxY];
  const formatSpeedTick = (tick: number) =>
    `${Number.isInteger(tick) ? tick : tick.toFixed(1)}/m`;

  return (
    <div className="space-y-2">
      <div className="overflow-x-auto">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="w-full h-auto"
          style={{ minWidth: `${Math.min(width, Math.max(320, points.length * 52))}px` }}
          role="img"
          aria-label={
            mode === "speed"
              ? `Weekly median puzzles per minute and IQR for ${scope}`
              : mode === "fast"
              ? `Weekly fast-solve rate for ${scope}`
              : `Weekly accuracy for ${scope}`
          }
        >
          {gridTicks.map((tick) => {
            const y = yFor(tick);
            return (
              <g key={tick}>
                <line
                  x1={padLeft}
                  x2={width - padRight}
                  y1={y}
                  y2={y}
                  stroke="rgba(148,163,184,0.16)"
                  strokeDasharray="3 3"
                />
                <text
                  x={padLeft - 6}
                  y={y + 3}
                  textAnchor="end"
                  className="fill-slate-500 text-[10px]"
                >
                  {mode === "speed" ? formatSpeedTick(tick) : `${Math.round(tick)}%`}
                </text>
              </g>
            );
          })}

          {points.map((point, idx) => {
            const x = xFor(idx);
            const fi = firstIqrs[idx];
            const ri = repeatIqrs[idx];
            const both = Boolean(fi && ri);
            const fx = both ? x - 3 : x;
            const rx = both ? x + 3 : x;
            return (
              <g key={`iqr-${point.week_start}`}>
                {fi && (
                  <g stroke="#38bdf8" strokeOpacity="0.45" strokeWidth="2">
                    <line x1={fx} x2={fx} y1={yFor(fi[0])} y2={yFor(fi[1])} />
                    <line x1={fx - 3} x2={fx + 3} y1={yFor(fi[0])} y2={yFor(fi[0])} />
                    <line x1={fx - 3} x2={fx + 3} y1={yFor(fi[1])} y2={yFor(fi[1])} />
                  </g>
                )}
                {ri && (
                  <g stroke="#10b981" strokeOpacity="0.45" strokeWidth="2">
                    <line x1={rx} x2={rx} y1={yFor(ri[0])} y2={yFor(ri[1])} />
                    <line x1={rx - 3} x2={rx + 3} y1={yFor(ri[0])} y2={yFor(ri[0])} />
                    <line x1={rx - 3} x2={rx + 3} y1={yFor(ri[1])} y2={yFor(ri[1])} />
                  </g>
                )}
              </g>
            );
          })}

          {repeatValues.filter((v) => v !== null).length >= 2 && (
            <polyline
              fill="none"
              stroke="#10b981"
              strokeWidth="2"
              strokeDasharray="5 4"
              points={polyline(repeatValues)}
            />
          )}
          {firstValues.filter((v) => v !== null).length >= 2 && (
            <polyline
              fill="none"
              stroke="#38bdf8"
              strokeWidth="2.5"
              points={polyline(firstValues)}
            />
          )}

          {points.map((point, idx) => {
            const x = xFor(idx);
            const fv = firstValues[idx];
            const rv = repeatValues[idx];
            const fi = firstIqrs[idx];
            const ri = repeatIqrs[idx];
            const bothIqr = Boolean(fi && ri);
            return (
              <g key={point.week_start}>
                {fv !== null && (
                  <circle cx={bothIqr ? x - 3 : x} cy={yFor(fv)} r="4" className="fill-sky-400">
                    <title>
                      {`Week of ${point.label} · ${scope} first sight: ${
                        mode === "speed"
                          ? `med ${fv.toFixed(1)}/min (${formatSeconds(point.first_median_ms)})`
                          : mode === "fast"
                          ? `${fv.toFixed(1)}% fast & right`
                          : `${fv.toFixed(1)}%`
                      }${
                        fi ? ` · IQR ${fi[0].toFixed(1)}–${fi[1].toFixed(1)}/min` : ""
                      } (n=${point.first_attempts})`}
                    </title>
                  </circle>
                )}
                {rv !== null && (
                  <circle cx={bothIqr ? x + 3 : x} cy={yFor(rv)} r="3.5" className="fill-emerald-400">
                    <title>
                      {`Week of ${point.label} · ${scope} repeats: ${
                        mode === "speed"
                          ? `med ${rv.toFixed(1)}/min (${formatSeconds(point.repeat_median_ms)})`
                          : mode === "fast"
                          ? `${rv.toFixed(1)}% fast & right`
                          : `${rv.toFixed(1)}%`
                      }${
                        ri ? ` · IQR ${ri[0].toFixed(1)}–${ri[1].toFixed(1)}/min` : ""
                      } (n=${point.repeat_attempts})`}
                    </title>
                  </circle>
                )}
                <text
                  x={x}
                  y={height - 10}
                  textAnchor="middle"
                  className="fill-slate-400 text-[10px]"
                >
                  {point.label}
                </text>
              </g>
            );
          })}
        </svg>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
        <div className="flex flex-wrap items-center gap-3">
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full bg-sky-400" />
            First sight
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-full bg-emerald-400" />
            Repeats
          </span>
          {mode === "speed" && (
            <span className="text-slate-500">Bars show IQR (25th–75th percentile)</span>
          )}
        </div>
        <span className="text-slate-500">
          {hiddenWeekCount > 0
            ? `${hiddenWeekCount} week${hiddenWeekCount === 1 ? "" : "s"} with n < ${MIN_TREND_SAMPLES} hidden.`
            : points.length < 2
            ? "Trend lines appear after 2 qualifying weeks."
            : null}
        </span>
      </div>
    </div>
  );
}

function StatCard({
  label,
  value,
  detail,
  tone = "sky",
}: {
  label: string;
  value: string;
  detail: string;
  tone?: "sky" | "emerald" | "amber";
}) {
  const color =
    tone === "emerald"
      ? "text-emerald-300"
      : tone === "amber"
      ? "text-amber-300"
      : "text-sky-300";
  return (
    <div className="p-3 rounded-xl bg-[#161d26] border border-slate-800">
      <div className="text-[10px] uppercase tracking-wide text-slate-500">{label}</div>
      <div className={`text-lg font-bold mt-0.5 tabular-nums ${color}`}>{value}</div>
      <div className="text-[11px] text-slate-500 mt-0.5">{detail}</div>
    </div>
  );
}

function DeltaCard({
  label,
  value,
  suffix,
  invert = false,
}: {
  label: string;
  value: number | null;
  suffix: string;
  invert?: boolean;
}) {
  const isZero = value === 0;
  const positive = (value ?? 0) > 0;
  const good = invert ? !positive : positive;
  return (
    <div className="p-2.5 rounded-lg bg-slate-900/60 border border-slate-800 flex items-center justify-between gap-2">
      <div className="text-xs text-slate-400">{label}</div>
      <div
        className={`text-sm font-bold tabular-nums ${
          value === null || isZero
            ? "text-slate-400"
            : good
            ? "text-emerald-300"
            : "text-rose-300"
        }`}
      >
        {value === null
          ? "—"
          : `${value > 0 ? "+" : ""}${value}${suffix ? ` ${suffix}` : ""}`}
      </div>
    </div>
  );
}
