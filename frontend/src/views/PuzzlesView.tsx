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
  PuzzleAttemptBucket,
  PuzzleProgress,
  PuzzleResult,
  PuzzleSpeedStats,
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
const BAND_COLORS: Record<string, string> = {
  "<1200": "#94a3b8",
  "1200-1599": "#38bdf8",
  "1600-1999": "#34d399",
  "2000-2399": "#fbbf24",
  "2400+": "#fb7185",
};
const ATTEMPT_BUCKET_META: Array<{
  key: PuzzleAttemptBucket;
  label: string;
  color: string;
}> = [
  { key: "1", label: "1st", color: "#38bdf8" },
  { key: "2", label: "2nd", color: "#34d399" },
  { key: "3", label: "3rd", color: "#fbbf24" },
  { key: "4+", label: "4+", color: "#a78bfa" },
];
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

function msToPerMin(ms: number | null | undefined): number | null {
  if (ms === null || ms === undefined || ms <= 0) return null;
  return 60000 / ms;
}

function formatSpeedIqr(q1Ms: number | null, q3Ms: number | null): string {
  // Strictly decreasing transform: q3_ms -> lower pace, q1_ms -> upper pace.
  const low = msToPerMin(q3Ms);
  const high = msToPerMin(q1Ms);
  if (low === null || high === null) return "";
  return ` · IQR ${low.toFixed(1)}–${high.toFixed(1)}/min`;
}

function SpeedStatsPanel({
  stats,
  loading,
}: {
  stats: PuzzleSpeedStats | null;
  loading: boolean;
}) {
  const [volumeMode, setVolumeMode] = useState<"attempt" | "band">("attempt");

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
  const weeks = stats.weekly_trend ?? [];
  const weekLabels = weeks.map((w) => w.label);
  const attemptLabels = ATTEMPT_BUCKET_META.map((m) => m.label);
  const repeatCurve = stats.repeat_curve ?? [];
  const curveByBand = new Map(repeatCurve.map((item) => [item.bucket, item]));
  const activeBands = BAND_ORDER.filter(
    (bucket) =>
      curveByBand.has(bucket) || weeks.some((week) => Boolean(week.by_band[bucket]))
  );
  const firstSolvedPerMin = msToPerMin(totals.first_solved_median_ms_last_14);

  const firstSightAccuracySeries: ChartSeries[] = activeBands
    .map((bucket) => ({
      bucket,
      color: BAND_COLORS[bucket] ?? "#94a3b8",
      points: weeks.map((week) => {
        const slice = week.by_band[bucket];
        if (!slice || slice.first_attempts === 0) {
          return { value: null, n: 0, tooltip: "", shortValue: "" };
        }
        return {
          value: slice.first_accuracy,
          n: slice.first_attempts,
          shortValue: formatPct(slice.first_accuracy),
          tooltip: `${bucket}: ${formatPct(slice.first_accuracy)} (n=${slice.first_attempts})`,
        };
      }),
    }))
    .filter((s) => s.points.some((p) => p.value !== null));

  const firstSightSpeedSeries: ChartSeries[] = activeBands
    .map((bucket) => ({
      bucket,
      color: BAND_COLORS[bucket] ?? "#94a3b8",
      points: weeks.map((week) => {
        const slice = week.by_band[bucket];
        const perMin = slice ? msToPerMin(slice.first_solved_median_ms) : null;
        if (!slice || slice.first_solved_count === 0 || perMin === null) {
          return { value: null, n: 0, tooltip: "", shortValue: "" };
        }
        return {
          value: perMin,
          n: slice.first_solved_count,
          shortValue: `${perMin.toFixed(1)}/m`,
          tooltip: `${bucket}: ${perMin.toFixed(1)}/min (med ${formatSeconds(
            slice.first_solved_median_ms
          )})${formatSpeedIqr(
            slice.first_solved_q1_ms,
            slice.first_solved_q3_ms
          )} (n=${slice.first_solved_count} solved)`,
        };
      }),
    }))
    .filter((s) => s.points.some((p) => p.value !== null));

  const repeatAccuracySeries: ChartSeries[] = activeBands
    .map((bucket) => {
      const band = curveByBand.get(bucket);
      return {
        bucket,
        color: BAND_COLORS[bucket] ?? "#94a3b8",
        points: ATTEMPT_BUCKET_META.map(({ key }) => {
          const pt = band?.points[key];
          if (!pt || pt.attempts === 0) {
            return { value: null, n: 0, tooltip: "", shortValue: "" };
          }
          return {
            value: pt.accuracy,
            n: pt.attempts,
            shortValue: formatPct(pt.accuracy),
            tooltip: `${bucket}: ${formatPct(pt.accuracy)} (n=${pt.attempts})`,
          };
        }),
      };
    })
    .filter((s) => s.points.some((p) => p.value !== null));

  const repeatSpeedSeries: ChartSeries[] = activeBands
    .map((bucket) => {
      const band = curveByBand.get(bucket);
      return {
        bucket,
        color: BAND_COLORS[bucket] ?? "#94a3b8",
        points: ATTEMPT_BUCKET_META.map(({ key }) => {
          const pt = band?.points[key];
          const perMin = pt ? msToPerMin(pt.solved_median_ms) : null;
          if (!pt || pt.solved_count === 0 || perMin === null) {
            return { value: null, n: 0, tooltip: "", shortValue: "" };
          }
          return {
            value: perMin,
            n: pt.solved_count,
            shortValue: `${perMin.toFixed(1)}/m`,
            tooltip: `${bucket}: ${perMin.toFixed(1)}/min (med ${formatSeconds(
              pt.solved_median_ms
            )})${formatSpeedIqr(
              pt.solved_q1_ms,
              pt.solved_q3_ms
            )} (n=${pt.solved_count} solved)`,
          };
        }),
      };
    })
    .filter((s) => s.points.some((p) => p.value !== null));

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2">
        <StatCard
          label="Last 14 days"
          value={`${totals.attempts_last_14} tries`}
          detail={`${totals.first_sight_attempts} first · ${totals.repeat_attempts} repeat`}
        />
        <StatCard
          label="First-sight acc (14d)"
          value={formatPct(totals.first_accuracy_last_14)}
          detail={`Overall ${formatPct(totals.accuracy_last_14)} · Fast & right ${formatPct(
            totals.first_fast_rate_last_14
          )}`}
        />
        <StatCard
          label="First-sight speed (14d)"
          value={firstSolvedPerMin !== null ? `${firstSolvedPerMin.toFixed(1)}/min` : "—"}
          detail={`Solved median ${formatSeconds(totals.first_solved_median_ms_last_14)}`}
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

      {activeBands.length > 0 && (
        <div className="px-3 py-2 rounded-xl bg-[#161d26] border border-slate-800 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
          <div className="flex flex-wrap items-center gap-3">
            {activeBands.map((bucket) => (
              <span key={bucket} className="inline-flex items-center gap-1.5 font-mono">
                <span
                  className="w-2.5 h-2.5 rounded-full"
                  style={{ backgroundColor: BAND_COLORS[bucket] ?? "#94a3b8" }}
                />
                {bucket}
              </span>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-3 text-slate-500">
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full bg-slate-300" />
              n ≥ {MIN_TREND_SAMPLES}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full border-[1.5px] border-slate-300/70 bg-[#161d26]" />
              n &lt; {MIN_TREND_SAMPLES}
            </span>
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
        <section className="p-4 rounded-xl bg-[#161d26] border border-slate-800 space-y-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-100">
              First-sight accuracy over time
            </h3>
            <p className="text-[11px] text-slate-500 mt-0.5">
              Weekly %, attempt #1 only (last 12 weeks).
            </p>
          </div>
          <MultiBandLineChart
            xLabels={weekLabels}
            series={firstSightAccuracySeries}
            yFormat="pct"
            ariaLabel="Weekly first-sight accuracy by rating band"
            emptyMessage="No first-sight attempts in the last 12 weeks yet."
          />
        </section>

        <section className="p-4 rounded-xl bg-[#161d26] border border-slate-800 space-y-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-100">
              First-sight solved speed over time
            </h3>
            <p className="text-[11px] text-slate-500 mt-0.5">
              Weekly median puzzles/min on solved attempt #1 tries (higher is faster).
            </p>
          </div>
          <MultiBandLineChart
            xLabels={weekLabels}
            series={firstSightSpeedSeries}
            yFormat="speed"
            ariaLabel="Weekly first-sight solved speed by rating band"
            emptyMessage="No solved first-sight attempts in the last 12 weeks yet."
          />
        </section>

        <section className="p-4 rounded-xl bg-[#161d26] border border-slate-800 space-y-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-100">
              Accuracy by attempt #
            </h3>
            <p className="text-[11px] text-slate-500 mt-0.5">
              Last 12 weeks. Higher repeats skew toward missed puzzles returning every 2d.
            </p>
          </div>
          <MultiBandLineChart
            xLabels={attemptLabels}
            series={repeatAccuracySeries}
            yFormat="pct"
            ariaLabel="Accuracy by attempt number and rating band"
            emptyMessage="No puzzle attempts in the last 12 weeks yet."
          />
        </section>

        <section className="p-4 rounded-xl bg-[#161d26] border border-slate-800 space-y-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-100">
              Solved speed by attempt #
            </h3>
            <p className="text-[11px] text-slate-500 mt-0.5">
              Last 12 weeks, solved tries only. Higher repeats skew toward stickier puzzles.
            </p>
          </div>
          <MultiBandLineChart
            xLabels={attemptLabels}
            series={repeatSpeedSeries}
            yFormat="speed"
            ariaLabel="Solved speed by attempt number and rating band"
            emptyMessage="No solved attempts in the last 12 weeks yet."
          />
        </section>

        <section className="p-4 rounded-xl bg-[#161d26] border border-slate-800 space-y-3 lg:col-span-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-slate-100">Weekly volume</h3>
              <p className="text-[11px] text-slate-500 mt-0.5">
                {volumeMode === "attempt"
                  ? "All attempts per week, stacked by attempt # (last 12 weeks)."
                  : "All attempts per week, stacked by rating band (last 12 weeks)."}
              </p>
            </div>
            <div className="inline-flex rounded-lg bg-slate-900 border border-slate-800 p-0.5 text-[11px]">
              <button
                onClick={() => setVolumeMode("attempt")}
                className={`px-2.5 py-1 rounded-md font-semibold ${
                  volumeMode === "attempt"
                    ? "bg-emerald-500/20 text-emerald-300"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                Attempt #
              </button>
              <button
                onClick={() => setVolumeMode("band")}
                className={`px-2.5 py-1 rounded-md font-semibold ${
                  volumeMode === "band"
                    ? "bg-emerald-500/20 text-emerald-300"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                Rating band
              </button>
            </div>
          </div>
          <WeeklyVolumeChart
            points={weeks}
            mode={volumeMode}
            activeBands={activeBands}
          />
        </section>
      </div>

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

interface ChartPoint {
  value: number | null;
  n: number;
  tooltip: string;
  shortValue: string;
}

interface ChartSeries {
  bucket: string;
  color: string;
  points: ChartPoint[];
}

function MultiBandLineChart({
  xLabels,
  series,
  yFormat,
  ariaLabel,
  emptyMessage,
  minQualified = MIN_TREND_SAMPLES,
}: {
  xLabels: string[];
  series: ChartSeries[];
  yFormat: "pct" | "speed";
  ariaLabel: string;
  emptyMessage: string;
  minQualified?: number;
}) {
  const [activeCol, setActiveCol] = useState<number | null>(null);
  const hasAnyPoint =
    xLabels.length > 0 && series.some((s) => s.points.some((p) => p.value !== null));
  if (!hasAnyPoint) {
    return <p className="text-xs text-slate-500">{emptyMessage}</p>;
  }

  const width = Math.max(380, xLabels.length * 46);
  const height = 186;
  const padLeft = 40;
  const padRight = 18;
  const padTop = 18;
  const padBottom = 28;
  const innerW = width - padLeft - padRight;
  const innerH = height - padTop - padBottom;

  let maxY = 100;
  if (yFormat === "speed") {
    const qualifiedValues: number[] = [];
    const allValues: number[] = [];
    for (const s of series) {
      for (const p of s.points) {
        if (p.value === null || !Number.isFinite(p.value)) continue;
        allValues.push(p.value);
        if (p.n >= minQualified) qualifiedValues.push(p.value);
      }
    }
    const rawMax =
      qualifiedValues.length > 0
        ? Math.min(Math.max(...allValues), Math.max(...qualifiedValues) * 1.35)
        : Math.max(0.5, ...allValues);
    const padded = rawMax * 1.15;
    maxY = padded > 10 ? Math.ceil(padded / 2) * 2 : Math.max(1, Math.ceil(padded * 2) / 2);
  }

  const xFor = (idx: number) =>
    xLabels.length === 1
      ? padLeft + innerW / 2
      : padLeft + (idx / (xLabels.length - 1)) * innerW;
  const yFor = (val: number) =>
    padTop + innerH - (Math.max(0, Math.min(maxY, val)) / maxY) * innerH;

  // Fan out dots that would otherwise overlap at the same x-position so no
  // series can hide another (e.g. two bands both near 89% in the same week).
  const xOffsets: number[][] = series.map(() => new Array(xLabels.length).fill(0));
  for (let idx = 0; idx < xLabels.length; idx += 1) {
    const placed: Array<{ sIdx: number; y: number }> = [];
    series.forEach((s, sIdx) => {
      const val = s.points[idx]?.value;
      if (val !== null && val !== undefined) {
        placed.push({ sIdx, y: yFor(val) });
      }
    });
    placed.sort((a, b) => a.y - b.y);
    const clusters: Array<Array<{ sIdx: number; y: number }>> = [];
    for (const item of placed) {
      const prev = clusters[clusters.length - 1];
      if (prev && item.y - prev[prev.length - 1].y < 8.5) {
        prev.push(item);
      } else {
        clusters.push([item]);
      }
    }
    for (const cluster of clusters) {
      if (cluster.length <= 1) continue;
      cluster.forEach((item, pos) => {
        xOffsets[item.sIdx][idx] = (pos - (cluster.length - 1) / 2) * 9;
      });
    }
  }

  const gridTicks = [0, maxY / 2, maxY];
  const formatSpeedTick = (tick: number) =>
    `${Number.isInteger(tick) ? tick : tick.toFixed(1)}/m`;

  const qualifiedRuns = (sIdx: number, points: ChartPoint[]): string[] => {
    const runs: string[] = [];
    let current: string[] = [];
    points.forEach((p, idx) => {
      if (p.value !== null && p.n >= minQualified) {
        current.push(
          `${(xFor(idx) + xOffsets[sIdx][idx]).toFixed(1)},${yFor(p.value).toFixed(1)}`
        );
      } else if (current.length > 0) {
        if (current.length >= 2) runs.push(current.join(" "));
        current = [];
      }
    });
    if (current.length >= 2) runs.push(current.join(" "));
    return runs;
  };

  const focusedCol =
    activeCol !== null && activeCol < xLabels.length ? activeCol : null;
  const focusedItems =
    focusedCol !== null
      ? series
          .map((s) => ({ bucket: s.bucket, color: s.color, point: s.points[focusedCol] }))
          .filter((item) => item.point && item.point.value !== null)
      : [];

  return (
    <div className="space-y-1.5">
      <div className="overflow-x-auto">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="w-full h-auto"
          style={{ minWidth: `${Math.min(width, Math.max(300, xLabels.length * 42))}px` }}
          role="img"
          aria-label={ariaLabel}
          onMouseLeave={() => setActiveCol(null)}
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
                  {yFormat === "speed" ? formatSpeedTick(tick) : `${Math.round(tick)}%`}
                </text>
              </g>
            );
          })}

          {focusedCol !== null && (
            <line
              x1={xFor(focusedCol)}
              x2={xFor(focusedCol)}
              y1={padTop}
              y2={padTop + innerH}
              stroke="rgba(148,163,184,0.28)"
              strokeWidth="1"
              pointerEvents="none"
            />
          )}

          {series.map((s, sIdx) =>
            qualifiedRuns(sIdx, s.points).map((coords, runIdx) => (
              <polyline
                key={`${s.bucket}-run-${runIdx}`}
                fill="none"
                stroke={s.color}
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
                points={coords}
                pointerEvents="none"
              />
            ))
          )}

          {series.map((s, sIdx) =>
            s.points.map((p, idx) => {
              if (p.value === null) return null;
              const cx = xFor(idx) + xOffsets[sIdx][idx];
              const clippedAbove = yFormat === "speed" && p.value > maxY;
              const cy = yFor(p.value);
              const qualified = p.n >= minQualified;
              return (
                <g key={`${s.bucket}-${idx}`} pointerEvents="none">
                  {qualified ? (
                    <circle
                      cx={cx}
                      cy={cy}
                      r="3.5"
                      fill={s.color}
                      stroke="#161d26"
                      strokeWidth="1.2"
                    />
                  ) : (
                    <circle
                      cx={cx}
                      cy={cy}
                      r="3.2"
                      fill="#161d26"
                      stroke={s.color}
                      strokeWidth="1.6"
                      strokeOpacity="0.82"
                    />
                  )}
                  {clippedAbove && (
                    <path
                      d={`M ${cx - 3.5} ${cy - 6} L ${cx} ${cy - 10} L ${cx + 3.5} ${cy - 6}`}
                      fill="none"
                      stroke={s.color}
                      strokeWidth="1.4"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  )}
                </g>
              );
            })
          )}

          {xLabels.map((label, idx) => {
            const cx = xFor(idx);
            const step = xLabels.length > 1 ? innerW / (xLabels.length - 1) : innerW;
            const rectX =
              idx === 0 ? padLeft - 10 : cx - step / 2;
            const rectW =
              xLabels.length === 1
                ? innerW + 20
                : idx === 0 || idx === xLabels.length - 1
                ? step / 2 + 10
                : step;
            const lines = series
              .map((s) => {
                const pt = s.points[idx];
                if (!pt || pt.value === null) return null;
                const clipped = yFormat === "speed" && pt.value > maxY;
                return `${pt.tooltip}${clipped ? " · above scale" : ""}`;
              })
              .filter((line): line is string => line !== null);
            return (
              <g key={`col-${label}-${idx}`}>
                <rect
                  x={rectX}
                  y={padTop - 8}
                  width={rectW}
                  height={innerH + 26}
                  fill="transparent"
                  className="cursor-pointer"
                  onMouseEnter={() => setActiveCol(idx)}
                  onClick={() => setActiveCol((prev) => (prev === idx ? null : idx))}
                >
                  <title>
                    {lines.length > 0 ? `${label}\n${lines.join("\n")}` : label}
                  </title>
                </rect>
                <text
                  x={cx}
                  y={height - 9}
                  textAnchor="middle"
                  pointerEvents="none"
                  className={`text-[10px] ${
                    focusedCol === idx ? "fill-slate-100 font-semibold" : "fill-slate-400"
                  }`}
                >
                  {label}
                </text>
              </g>
            );
          })}
        </svg>
      </div>
      <div className="min-h-[18px] text-[11px] text-slate-400 flex flex-wrap items-center gap-x-2.5 gap-y-1">
        {focusedCol !== null && focusedItems.length > 0 ? (
          <>
            <span className="font-semibold text-slate-200">{xLabels[focusedCol]}</span>
            {focusedItems.map(({ bucket, color, point }) => (
              <span
                key={bucket}
                className="inline-flex items-center gap-1 tabular-nums"
              >
                <span
                  className="w-2 h-2 rounded-full"
                  style={
                    point.n >= minQualified
                      ? { backgroundColor: color }
                      : { border: `1.5px solid ${color}` }
                  }
                />
                <span className="font-mono text-slate-400">{bucket}</span>
                <span className="text-slate-200">{point.shortValue}</span>
                <span className="text-slate-500">(n={point.n})</span>
              </span>
            ))}
          </>
        ) : (
          <span className="text-slate-500">Hover or tap a column for all bands.</span>
        )}
      </div>
    </div>
  );
}

function WeeklyVolumeChart({
  points,
  mode,
  activeBands,
}: {
  points: PuzzleSpeedWeeklyPoint[];
  mode: "attempt" | "band";
  activeBands: string[];
}) {
  if (points.length === 0) {
    return <p className="text-xs text-slate-500">No attempts in the last 12 weeks yet.</p>;
  }

  const segments =
    mode === "attempt"
      ? ATTEMPT_BUCKET_META.map((m) => ({ key: m.key, label: m.label, color: m.color }))
      : activeBands.map((bucket) => ({
          key: bucket,
          label: bucket,
          color: BAND_COLORS[bucket] ?? "#94a3b8",
        }));

  const width = Math.max(640, points.length * 64);
  const height = 186;
  const padLeft = 40;
  const padRight = 18;
  const padTop = 18;
  const padBottom = 28;
  const innerW = width - padLeft - padRight;
  const innerH = height - padTop - padBottom;

  const countsFor = (p: PuzzleSpeedWeeklyPoint): Record<string, number> =>
    mode === "attempt" ? p.attempt_counts ?? {} : p.band_counts ?? {};

  const totals = points.map((p) => {
    const counts = countsFor(p);
    return segments.reduce((sum, s) => sum + (counts[s.key] ?? 0), 0);
  });
  const maxTotal = Math.max(4, Math.ceil((Math.max(1, ...totals) * 1.15) / 2) * 2);
  const yFor = (val: number) =>
    padTop + innerH - (Math.max(0, Math.min(maxTotal, val)) / maxTotal) * innerH;
  const slotW = innerW / points.length;
  const barW = Math.min(44, Math.max(18, slotW * 0.48));
  const gridTicks = [0, Math.round(maxTotal / 2), maxTotal];
  const baseY = padTop + innerH;

  return (
    <div className="space-y-2">
      <div className="overflow-x-auto">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="w-full h-auto"
          style={{ minWidth: `${Math.min(width, Math.max(320, points.length * 52))}px` }}
          role="img"
          aria-label={
            mode === "attempt"
              ? "Weekly puzzle volume stacked by attempt number"
              : "Weekly puzzle volume stacked by rating band"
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
                  {tick}
                </text>
              </g>
            );
          })}

          {points.map((point, idx) => {
            const cx = padLeft + (idx + 0.5) * slotW;
            const x = cx - barW / 2;
            const counts = countsFor(point);
            const total = totals[idx];
            const breakdown = segments
              .filter((s) => (counts[s.key] ?? 0) > 0)
              .map((s) => `${counts[s.key] ?? 0} ${s.label}`)
              .join(" · ");
            const topKey = [...segments]
              .reverse()
              .find((s) => (counts[s.key] ?? 0) > 0)?.key;
            let currentY = baseY;

            return (
              <g key={point.week_start}>
                <title>
                  {`Week of ${point.label}: ${total} tries${breakdown ? ` (${breakdown})` : ""}`}
                </title>
                <rect
                  x={padLeft + idx * slotW}
                  y={padTop}
                  width={slotW}
                  height={innerH}
                  fill="transparent"
                />
                {segments.map((s) => {
                  const count = counts[s.key] ?? 0;
                  if (count <= 0) return null;
                  const segH = (count / maxTotal) * innerH;
                  currentY -= segH;
                  return (
                    <rect
                      key={s.key}
                      x={x}
                      y={currentY}
                      width={barW}
                      height={segH}
                      rx={s.key === topKey ? 2.5 : 0}
                      fill={s.color}
                      fillOpacity="0.85"
                    />
                  );
                })}
                <text
                  x={cx}
                  y={Math.max(12, baseY - (total / maxTotal) * innerH - 4)}
                  textAnchor="middle"
                  className="fill-slate-300 text-[10px] tabular-nums"
                >
                  {total}
                </text>
                <text
                  x={cx}
                  y={height - 9}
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
          {segments.map((s) => (
            <span
              key={s.key}
              className={`inline-flex items-center gap-1.5 ${
                mode === "band" ? "font-mono" : ""
              }`}
            >
              <span
                className="w-2.5 h-2.5 rounded-sm"
                style={{ backgroundColor: s.color, opacity: 0.85 }}
              />
              {s.label}
            </span>
          ))}
        </div>
        <span className="text-slate-500">All active weeks shown.</span>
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
