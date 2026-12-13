import { useEffect, useMemo, useState } from "react";
import { Chess } from "chess.js";
import {
  ArrowRight,
  CheckCircle2,
  Clock3,
  Eye,
  Gauge,
  LockKeyhole,
  Puzzle as PuzzleIcon,
  RefreshCw,
  Trophy,
  XCircle,
  Zap,
} from "lucide-react";
import { api } from "../api";
import { ChessBoard } from "../components/ChessBoard";
import type {
  Color,
  PuzzleDifficulty,
  PuzzleProgress,
  PuzzleResult,
  PuzzleSpeedStats,
  PuzzleStart,
} from "../types";

const ANGLES = [
  { value: "mix", label: "Mixed themes" },
  { value: "mate", label: "Mates" },
  { value: "mateIn1", label: "Mate in 1" },
  { value: "mateIn2", label: "Mate in 2" },
  { value: "fork", label: "Forks" },
  { value: "pin", label: "Pins" },
  { value: "sacrifice", label: "Sacrifices" },
  { value: "endgame", label: "Endgames" },
  { value: "opening", label: "Openings" },
  { value: "deflection", label: "Deflection" },
];

function isResult(value: PuzzleProgress | PuzzleResult): value is PuzzleResult {
  return "elapsed_ms" in value;
}

function formatSeconds(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return "—";
  return `${(ms / 1000).toFixed(1)}s`;
}

function fullFen(fen: string): string {
  const parts = fen.trim().split(/\s+/);
  return parts.length === 4 ? `${parts.join(" ")} 0 1` : fen;
}

export function PuzzlesView() {
  const [subTab, setSubTab] = useState<"puzzles" | "stats">("puzzles");
  const [angle, setAngle] = useState("mix");
  const [difficulty, setDifficulty] = useState<PuzzleDifficulty>("mixed");
  const [attempt, setAttempt] = useState<PuzzleStart | null>(null);
  const [result, setResult] = useState<PuzzleResult | null>(null);
  const [fen, setFen] = useState<string | null>(null);
  const [lastMove, setLastMove] = useState<[string, string] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stats, setStats] = useState<PuzzleSpeedStats | null>(null);
  const [statsLoading, setStatsLoading] = useState(false);

  const startPuzzle = async () => {
    setLoading(true);
    setError(null);
    setResult(null);
    setLastMove(null);
    try {
      const started = await api.startPuzzle({ angle, difficulty });
      setAttempt(started);
      setFen(started.start_fen);
      if (started.trigger_uci) {
        setLastMove([started.trigger_uci.slice(0, 2), started.trigger_uci.slice(2, 4)]);
      }
    } catch (err) {
      setAttempt(null);
      setFen(null);
      setError(err instanceof Error ? err.message : "Could not load a puzzle");
    } finally {
      setLoading(false);
    }
  };

  const playMove = async (uci: string) => {
    if (!attempt || !fen || loading) return;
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
      if (response.final_fen) setFen(response.final_fen);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not reveal puzzle");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (subTab !== "stats") return;
    setStatsLoading(true);
    api
      .getPuzzleSpeedStats()
      .then(setStats)
      .catch((err) => setError(err instanceof Error ? err.message : "Could not load speed stats"))
      .finally(() => setStatsLoading(false));
  }, [subTab, result]);

  const orientation: Color = attempt?.user_color ?? result?.user_color ?? "white";
  const interactive = Boolean(attempt && fen && !result && !loading);
  const boardFen = fen ?? "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

  const solutionPreview = useMemo(() => {
    if (!result) return [];
    return result.solution_san.map((san, index) => ({
      san,
      label: `${Math.floor(index / 2) + 1}${index % 2 === 0 ? "." : "..."}`,
    }));
  }, [result]);

  return (
    <div className="max-w-6xl mx-auto px-2 sm:px-4 pt-3 pb-24 md:py-5 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-lg font-bold text-slate-100 flex items-center gap-2">
            <PuzzleIcon className="w-5 h-5 text-emerald-400" />
            Tactics
          </h1>
          <p className="text-xs text-slate-400 mt-0.5">
            Speed-Gated Woodpecker: fast solves graduate. The clock, rating, and themes
            stay hidden until reveal.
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
        <div className="grid grid-cols-1 md:grid-cols-[minmax(0,520px)_minmax(0,1fr)] gap-4 items-start">
          <div className="space-y-2.5 min-w-0">
            <div className="w-full max-w-[min(100vw-1rem,520px)] mx-auto flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                {attempt && (
                  <span className="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                    {attempt.first_sight ? "First sight" : `Repeat #${attempt.attempt_no}`}
                  </span>
                )}
                {result && (
                  <span
                    className={`px-2.5 py-0.5 rounded-full text-xs font-semibold border ${
                      result.solved
                        ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/30"
                        : "bg-rose-500/15 text-rose-300 border-rose-500/30"
                    }`}
                  >
                    {result.solved ? "Solved" : "Revealed"}
                  </span>
                )}
                {attempt && (
                  <span className="inline-flex items-center gap-1 text-[11px] text-slate-500">
                    <LockKeyhole className="w-3 h-3" />
                    Clock hidden
                  </span>
                )}
              </div>
              {attempt && (
                <button
                  onClick={() => void reveal()}
                  disabled={loading}
                  className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-[11px] text-slate-300"
                >
                  <Eye className="w-3.5 h-3.5" />
                  Reveal
                </button>
              )}
            </div>

            <ChessBoard
              fen={boardFen}
              orientation={orientation}
              interactive={interactive}
              movableColor={attempt?.user_color ?? "none"}
              lastMove={lastMove}
              onMove={(uci) => void playMove(uci)}
            />

            {result && (
              <div
                className={`w-full max-w-[min(100vw-1rem,520px)] mx-auto p-3 rounded-xl border space-y-2 ${
                  result.solved
                    ? "bg-emerald-500/10 border-emerald-500/35"
                    : "bg-rose-500/10 border-rose-500/35"
                }`}
              >
                <div className="flex items-center gap-2 text-xs font-semibold text-slate-100">
                  {result.solved ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                  ) : (
                    <XCircle className="w-4 h-4 text-rose-400" />
                  )}
                  {result.solved
                    ? "Correct — the server recognized your full solution"
                    : "Not solved"}
                  <span className="ml-auto text-[11px] font-normal text-slate-400 tabular-nums">
                    {formatSeconds(result.elapsed_ms)} / target{" "}
                    {formatSeconds(result.target_ms)}
                  </span>
                </div>
                <div>
                  <div className="text-[10px] uppercase tracking-wide text-slate-500 mb-1">
                    Solution
                  </div>
                  <div className="text-xs font-mono text-slate-100 flex flex-wrap gap-x-2 gap-y-1">
                    {solutionPreview.map((move, index) => (
                      <span key={index} className="whitespace-nowrap">
                        <span className="text-slate-500">{move.label}</span>{" "}
                        <strong>{move.san}</strong>
                      </span>
                    ))}
                  </div>
                </div>
              </div>
            )}

            <div className="w-full max-w-[min(100vw-1rem,520px)] mx-auto">
              {!attempt && !result && (
                <button
                  onClick={() => void startPuzzle()}
                  disabled={loading}
                  className="w-full py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-sm flex items-center justify-center gap-2 disabled:opacity-60"
                >
                  <PuzzleIcon className="w-4 h-4" />
                  {loading ? "Loading personalized puzzle…" : "Start next puzzle"}
                </button>
              )}
              {attempt && (
                <div className="p-3 rounded-xl bg-[#161d26] border border-slate-800 text-xs text-slate-400 flex items-center gap-2">
                  <Clock3 className="w-4 h-4 text-sky-400 shrink-0" />
                  Find the best move. Fast, correct solutions build your graduation streak.
                </div>
              )}
              {result && (
                <button
                  onClick={() => void startPuzzle()}
                  disabled={loading}
                  className="w-full py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-sm flex items-center justify-center gap-2 disabled:opacity-60"
                >
                  <RefreshCw className="w-4 h-4" />
                  {loading ? "Loading…" : "Next puzzle"}
                </button>
              )}
            </div>
          </div>

          <div className="space-y-3 min-w-0">
            <section className="p-4 rounded-xl bg-[#161d26] border border-slate-800 space-y-3">
              <h2 className="text-sm font-semibold text-slate-100">Woodpecker settings</h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <label className="text-[11px] text-slate-400 space-y-1">
                  <span>Theme / angle</span>
                  <select
                    value={angle}
                    disabled={Boolean(attempt)}
                    onChange={(event) => setAngle(event.target.value)}
                    className="w-full bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-2 text-xs text-slate-100 disabled:opacity-50"
                  >
                    {ANGLES.map((item) => (
                      <option key={item.value} value={item.value}>
                        {item.label}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="text-[11px] text-slate-400 space-y-1">
                  <span>Difficulty</span>
                  <select
                    value={difficulty}
                    disabled={Boolean(attempt)}
                    onChange={(event) =>
                      setDifficulty(event.target.value as PuzzleDifficulty)
                    }
                    className="w-full bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-2 text-xs text-slate-100 disabled:opacity-50"
                  >
                    <option value="mixed">Mixed (33% each)</option>
                    <option value="easier">Easier</option>
                    <option value="normal">Normal</option>
                    <option value="harder">Harder</option>
                  </select>
                </label>
              </div>
              <p className="text-[11px] text-slate-500">
                Pool puzzles are reused across users by position. Missing puzzles are fetched
                with your Lichess token so they are calibrated to your rating.
              </p>
            </section>

            {result ? (
              <section className="p-4 rounded-xl bg-[#161d26] border border-slate-800 space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2">
                    {result.solved ? (
                      <CheckCircle2 className="w-5 h-5 text-emerald-400" />
                    ) : (
                      <XCircle className="w-5 h-5 text-rose-400" />
                    )}
                    <div>
                      <h3 className="text-sm font-semibold text-slate-100">
                        {result.solved
                          ? result.is_fast
                            ? "Fast and accurate"
                            : "Solved — keep pushing the pace"
                          : "Not this time"}
                      </h3>
                      <p className="text-[11px] text-slate-500">
                        Timer, rating, and themes are revealed now.
                      </p>
                    </div>
                  </div>
                  {result.lichess_rating_diff !== null && (
                    <span className="px-2 py-1 rounded-lg bg-slate-900 border border-slate-700 text-xs font-bold text-emerald-300 tabular-nums">
                      {result.lichess_rating_diff > 0 ? "+" : ""}
                      {result.lichess_rating_diff} Lichess
                    </span>
                  )}
                </div>

                <div className="grid grid-cols-3 gap-2 text-center">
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
                </div>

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

                <div className="p-2.5 rounded-lg bg-slate-900/70 border border-slate-800">
                  <div className="text-[10px] uppercase text-slate-500 mb-1">Solution</div>
                  <div className="text-xs font-mono text-slate-200 flex flex-wrap gap-1">
                    {solutionPreview.map((move, index) => (
                      <span key={index} className="whitespace-nowrap">
                        <span className="text-slate-500">{move.label}</span> {move.san}
                      </span>
                    ))}
                  </div>
                </div>

                <div className="text-[11px] text-slate-400 flex flex-wrap gap-x-3 gap-y-1">
                  <span>
                    Next review: <strong className="text-slate-200">{result.interval_days}d</strong>
                  </span>
                  <span>
                    Fast streak: <strong className="text-slate-200">{result.fast_streak}</strong>
                  </span>
                  <span>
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
                    Open source game <ArrowRight className="w-3 h-3" />
                  </a>
                )}
              </section>
            ) : (
              <section className="p-4 rounded-xl bg-[#161d26] border border-slate-800 space-y-2">
                <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
                  <Trophy className="w-4 h-4 text-amber-400" />
                  Graduation path
                </div>
                <ol className="text-xs text-slate-400 space-y-1.5 list-decimal list-inside">
                  <li>Solve within the hidden target time to build a fast streak.</li>
                  <li>Two fast solves move the puzzle to a 3-day confirmation interval.</li>
                  <li>A fast confirmation graduates it to a 45-day interval.</li>
                  <li>Slow or missed attempts reset the fast streak and return tomorrow.</li>
                </ol>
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

function SpeedStatsPanel({
  stats,
  loading,
}: {
  stats: PuzzleSpeedStats | null;
  loading: boolean;
}) {
  if (loading && !stats) {
    return (
      <div className="p-6 rounded-xl bg-[#161d26] border border-slate-800 text-sm text-slate-400 animate-pulse">
        Loading speed statistics…
      </div>
    );
  }
  if (!stats) {
    return (
      <div className="p-6 rounded-xl bg-[#161d26] border border-slate-800 text-sm text-slate-400">
        Solve a few puzzles to unlock first-sight transfer statistics.
      </div>
    );
  }
  const totals = stats.totals;
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2">
        <StatCard label="Last 14 days" value={`${totals.attempts_last_14} tries`} detail={`${totals.accuracy_last_14 ?? "—"}% accuracy`} />
        <StatCard label="First-sight transfer" value={`${totals.first_sight_attempts} first`} detail={`${totals.repeat_attempts} repeat`} />
        <StatCard label="Impulsive misses" value={`${totals.impulsive_misses}`} detail={`${totals.impulsive_rate ?? "—"}% of recent tries`} tone="amber" />
        <StatCard label="Woodpecker queue" value={`${totals.due} due`} detail={`${totals.confirming} confirming · ${totals.mastered} mastered`} tone="emerald" />
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
        <DeltaCard label="Accuracy" value={stats.deltas.accuracy_pct} suffix="pp" />
        <DeltaCard label="Average time" value={stats.deltas.avg_ms} suffix="ms" invert />
        <DeltaCard label="Attempt volume" value={stats.deltas.attempts} suffix="" />
      </div>

      <section className="p-4 rounded-xl bg-[#161d26] border border-slate-800 space-y-3">
        <div>
          <h3 className="text-sm font-semibold text-slate-100">First sight vs repeat compression</h3>
          <p className="text-[11px] text-slate-500 mt-0.5">
            Comparing your first encounter with later Woodpecker cycles, by puzzle rating band.
          </p>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs min-w-[560px]">
            <thead>
              <tr className="text-left text-[10px] uppercase tracking-wide text-slate-500 border-b border-slate-800">
                <th className="py-2">Rating</th>
                <th className="py-2 text-right">First tries</th>
                <th className="py-2 text-right">First accuracy</th>
                <th className="py-2 text-right">Repeat tries</th>
                <th className="py-2 text-right">Repeat accuracy</th>
                <th className="py-2 text-right">Time compression</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {stats.bands.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-4 text-center text-slate-500">
                    No rated first-sight attempts yet.
                  </td>
                </tr>
              ) : (
                stats.bands.map((band) => (
                  <tr key={band.bucket} className="text-slate-300">
                    <td className="py-2 font-mono">{band.bucket}</td>
                    <td className="py-2 text-right tabular-nums">{band.first_attempts}</td>
                    <td className="py-2 text-right tabular-nums">{band.first_accuracy ?? "—"}%</td>
                    <td className="py-2 text-right tabular-nums">{band.repeat_attempts}</td>
                    <td className="py-2 text-right tabular-nums">{band.repeat_accuracy ?? "—"}%</td>
                    <td className="py-2 text-right tabular-nums">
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
    tone === "emerald" ? "text-emerald-300" : tone === "amber" ? "text-amber-300" : "text-sky-300";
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
  const positive = (value ?? 0) > 0;
  const good = invert ? !positive : positive;
  return (
    <div className="p-3 rounded-xl bg-[#161d26] border border-slate-800 flex items-center justify-between gap-2">
      <div className="text-xs text-slate-400">{label}</div>
      <div
        className={`text-sm font-bold tabular-nums ${
          value === null ? "text-slate-500" : good ? "text-emerald-300" : "text-rose-300"
        }`}
      >
        {value === null ? "—" : `${value > 0 ? "+" : ""}${value}${suffix ? ` ${suffix}` : ""}`}
      </div>
    </div>
  );
}
