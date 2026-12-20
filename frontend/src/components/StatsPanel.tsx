import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Clock,
  ExternalLink,
  Eye,
  EyeOff,
  Flame,
  Play,
  RefreshCw,
  Target,
  Trophy,
} from "lucide-react";
import { api } from "../api";
import type { Color, TrainingDashboard } from "../types";

interface StatsPanelProps {
  color: Color;
  onColorChange: (c: Color) => void;
  onLaunchTraining: (opts: {
    color: Color;
    studyId?: string | null;
    chapterId?: string | null;
    startFen?: string | null;
    opponentMode?: "realistic" | "rusty";
  }) => void;
}

function formatTimeAgo(iso: string | null): string {
  if (!iso) return "Never";
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return "—";
  const diffSec = Math.max(0, (Date.now() - ts) / 1000);
  if (diffSec < 90) return "Just now";
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 30) return `${days}d ago`;
  const months = Math.floor(days / 30);
  return `${months}mo ago`;
}

export function StatsPanel({ color, onColorChange, onLaunchTraining }: StatsPanelProps) {
  const [data, setData] = useState<TrainingDashboard | null>(null);
  const [loading, setLoading] = useState(false);
  const [chapterSort, setChapterSort] = useState<"needs_work" | "stale" | "mastered">("needs_work");
  const [peekedSpots, setPeekedSpots] = useState<Record<string, boolean>>({});

  const load = async (c: Color) => {
    setLoading(true);
    try {
      const res = await api.getStats(c);
      setData(res);
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load(color);
  }, [color]);

  const sortedChapters = useMemo(() => {
    if (!data) return [];
    const list = [...data.chapters];
    if (chapterSort === "needs_work") {
      return list; // backend default already sorts Needs Work first
    }
    if (chapterSort === "stale") {
      return list.sort((a, b) => {
        const da = a.days_since ?? 99999;
        const db = b.days_since ?? 99999;
        return db - da;
      });
    }
    return list.sort((a, b) => {
      if (b.mastery_pct !== a.mastery_pct) return b.mastery_pct - a.mastery_pct;
      return b.total_attempts - a.total_attempts;
    });
  }, [data, chapterSort]);

  const ov = data?.overview;
  const totalPos = Math.max(1, ov?.total_positions ?? 0);

  return (
    <div className="space-y-4">
      {/* Header Row: Color Toggle + Drill Problematic CTA */}
      <div className="p-3.5 rounded-xl bg-[#161d26] border border-slate-800 flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex items-center gap-2">
          <div className="inline-flex rounded-lg bg-slate-900 border border-slate-800 p-0.5">
            {(["white", "black"] as const).map((c) => (
              <button
                key={c}
                onClick={() => onColorChange(c)}
                className={`px-3 py-1 rounded-md text-xs font-semibold capitalize transition ${
                  color === c
                    ? "bg-emerald-500/20 text-emerald-300"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                {c === "white" ? "♔ White" : "♚ Black"}
              </button>
            ))}
          </div>
          <button
            onClick={() => void load(color)}
            disabled={loading}
            className="p-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-800 text-slate-400 hover:text-slate-200"
            title="Refresh stats"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
          </button>
        </div>

        <button
          onClick={() =>
            onLaunchTraining({
              color,
              studyId: null,
              chapterId: null,
              startFen: null,
              opponentMode: "rusty",
            })
          }
          className="flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-xs transition"
        >
          <Target className="w-3.5 h-3.5" />
          Practice weak &amp; rusty lines
        </button>
      </div>

      {/* Mastery Overview + Light Gamification */}
      {ov && (
        <div className="p-4 rounded-xl bg-[#161d26] border border-slate-800 space-y-4">
          <div className="flex flex-wrap items-end justify-between gap-2">
            <div>
              <div className="text-[11px] uppercase tracking-wider text-slate-400 font-semibold flex items-center gap-1.5">
                <Trophy className="w-3.5 h-3.5 text-emerald-400" />
                <span className="capitalize">{color} Openings Mastery</span>
              </div>
              <div className="flex items-baseline gap-2 mt-1">
                <span className="text-3xl font-bold text-slate-100 tabular-nums">
                  {ov.mastery_pct.toFixed(0)}%
                </span>
                <span className="text-xs text-slate-400">
                  {ov.mastered} mastered · {ov.learning} learning · {ov.rusty} rusty ·{" "}
                  {ov.problematic} needs work · {ov.unseen} unseen
                </span>
              </div>
            </div>

            <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-amber-500/15 border border-amber-500/30 text-amber-300 text-xs font-semibold tabular-nums">
              <Flame className="w-4 h-4 text-amber-400" />
              <span>
                {ov.daily_streak} day{ov.daily_streak === 1 ? "" : "s"} streak
              </span>
            </div>
          </div>

          {/* Segmented Mastery Bar */}
          <div className="h-3 rounded-full overflow-hidden flex bg-slate-900 border border-slate-800">
            <div
              className="bg-emerald-500 transition-all duration-300"
              style={{ width: `${(ov.mastered / totalPos) * 100}%` }}
              title={`Mastered: ${ov.mastered}`}
            />
            <div
              className="bg-sky-500 transition-all duration-300"
              style={{ width: `${(ov.learning / totalPos) * 100}%` }}
              title={`Learning: ${ov.learning}`}
            />
            <div
              className="bg-amber-400 transition-all duration-300"
              style={{ width: `${(ov.rusty / totalPos) * 100}%` }}
              title={`Rusty: ${ov.rusty}`}
            />
            <div
              className="bg-rose-500 transition-all duration-300"
              style={{ width: `${(ov.problematic / totalPos) * 100}%` }}
              title={`Needs work: ${ov.problematic}`}
            />
          </div>

          {/* 4 Compact Stat Tiles */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center">
            <div className="p-2.5 rounded-lg bg-slate-900/70 border border-slate-800">
              <div className="text-[10px] uppercase text-slate-400">Book Accuracy</div>
              <div className="text-base font-bold text-emerald-400 tabular-nums mt-0.5">
                {ov.overall_accuracy_pct !== null ? `${ov.overall_accuracy_pct}%` : "—"}
              </div>
              <div className="text-[10px] text-slate-500">{ov.total_attempts} moves tested</div>
            </div>
            <div className="p-2.5 rounded-lg bg-slate-900/70 border border-slate-800">
              <div className="text-[10px] uppercase text-slate-400">Coverage</div>
              <div className="text-base font-bold text-sky-300 tabular-nums mt-0.5">
                {ov.total_positions - ov.unseen}/{ov.total_positions}
              </div>
              <div className="text-[10px] text-slate-500">
                positions seen
                {ov.unreachable_positions ? ` (+${ov.unreachable_positions} off-tree)` : ""}
              </div>
              {ov.next_unseen && (
                <button
                  onClick={() =>
                    onLaunchTraining({
                      color,
                      studyId: ov.next_unseen!.study_id,
                      chapterId: ov.next_unseen!.chapter_id,
                      startFen: ov.next_unseen!.drill_fen,
                      opponentMode: "realistic",
                    })
                  }
                  className="mt-1.5 px-2 py-0.5 rounded bg-sky-500/15 hover:bg-sky-500/25 border border-sky-500/35 text-[10px] font-semibold text-sky-300"
                >
                  Practice unseen
                </button>
              )}
            </div>
            <div className="p-2.5 rounded-lg bg-slate-900/70 border border-slate-800">
              <div className="text-[10px] uppercase text-slate-400">Reviewed Rounds</div>
              <div className="text-base font-bold text-slate-100 tabular-nums mt-0.5">
                {ov.rounds_played}
              </div>
              <div className="text-[10px] text-slate-500">sparring sessions</div>
            </div>
            <div className="p-2.5 rounded-lg bg-slate-900/70 border border-slate-800">
              <div className="text-[10px] uppercase text-slate-400">Post-book CPL</div>
              <div className="text-base font-bold text-purple-300 tabular-nums mt-0.5">
                {ov.avg_oob_cpl !== null ? ov.avg_oob_cpl : "—"}
              </div>
              <div className="text-[10px] text-slate-500">out-of-book precision</div>
            </div>
          </div>

          {/* 14-day practice strip */}
          <div className="flex items-center justify-between gap-2 pt-1">
            <span className="text-[11px] text-slate-400">Activity (last 14 days)</span>
            <div className="flex items-center gap-1">
              {ov.activity_14d.map((day) => {
                const intensity =
                  day.count >= 25
                    ? "bg-emerald-400"
                    : day.count >= 10
                    ? "bg-emerald-500/80"
                    : day.count > 0
                    ? "bg-emerald-500/40"
                    : "bg-slate-800";
                return (
                  <div
                    key={day.date}
                    title={`${day.date}: ${day.count} training events`}
                    className={`w-3.5 h-3.5 rounded-sm ${intensity}`}
                  />
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* Trouble Spots (Individual Problematic Positions) */}
      {data && data.trouble_spots.length > 0 && (
        <section className="p-4 rounded-xl bg-[#161d26] border border-rose-500/25 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-rose-400" />
              <h3 className="text-sm font-semibold text-slate-100">
                Trouble Spots ({data.trouble_spots.length})
              </h3>
            </div>
            <span className="text-[11px] text-slate-400">
              Positions you missed — tap Drill to jump right in
            </span>
          </div>

          <div className="space-y-2 max-h-80 overflow-y-auto pr-0.5">
            {data.trouble_spots.map((spot) => {
              const peeked = Boolean(peekedSpots[spot.norm_fen]);
              return (
                <div
                  key={spot.norm_fen}
                  className="p-3 rounded-lg bg-slate-900/75 border border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span
                        className={`px-1.5 py-0.5 rounded text-[10px] font-bold tabular-nums ${
                          spot.accuracy_pct < 50
                            ? "bg-rose-500/20 text-rose-300"
                            : "bg-amber-500/20 text-amber-300"
                        }`}
                      >
                        {spot.correct}/{spot.attempts} ({spot.accuracy_pct.toFixed(0)}%)
                      </span>
                      <span className="font-mono text-xs text-slate-100 truncate">
                        {spot.line_san}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-400">
                      {spot.chapter_name && <span>{spot.chapter_name}</span>}
                      <span>·</span>
                      <span>Last seen {formatTimeAgo(spot.last_seen_at)}</span>
                      {peeked && (
                        <span className="text-emerald-300 font-mono font-semibold">
                          · Answer:{" "}
                          {spot.expected_moves_san && spot.expected_moves_san.length > 1
                            ? spot.expected_moves_san.join(" or ")
                            : spot.expected_move_san}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      onClick={() =>
                        setPeekedSpots((prev) => ({
                          ...prev,
                          [spot.norm_fen]: !prev[spot.norm_fen],
                        }))
                      }
                      className="inline-flex items-center gap-1 px-2 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-[11px] text-slate-300 border border-slate-700"
                      title="Peek expected move"
                    >
                      {peeked ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                      {peeked ? "Hide" : "Peek"}
                    </button>
                    <button
                      onClick={() =>
                        onLaunchTraining({
                          color,
                          studyId: spot.study_id,
                          chapterId: spot.chapter_id,
                          startFen: spot.drill_fen,
                          opponentMode: "rusty",
                        })
                      }
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-[11px] font-semibold text-slate-950"
                    >
                      <Play className="w-3 h-3 fill-current" />
                      Drill
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Per-Chapter / Line Breakdown */}
      {data && (
        <section className="p-4 rounded-xl bg-[#161d26] border border-slate-800 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-slate-100">
              Lines &amp; Chapters ({sortedChapters.length})
            </h3>
            <div className="inline-flex rounded-lg bg-slate-900 border border-slate-800 p-0.5 text-[11px]">
              {[
                { id: "needs_work" as const, label: "Needs Work" },
                { id: "stale" as const, label: "Least Recent" },
                { id: "mastered" as const, label: "Best Mastered" },
              ].map((s) => (
                <button
                  key={s.id}
                  onClick={() => setChapterSort(s.id)}
                  className={`px-2.5 py-1 rounded-md font-semibold transition ${
                    chapterSort === s.id
                      ? "bg-emerald-500/20 text-emerald-300"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  {s.label}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-2">
            {sortedChapters.map((ch) => {
              const badge =
                ch.status === "needs_work"
                  ? { label: "Needs Work", cls: "bg-rose-500/20 text-rose-300 border-rose-500/40" }
                  : ch.status === "rusty"
                  ? { label: "Rusty", cls: "bg-amber-500/20 text-amber-300 border-amber-500/40" }
                  : ch.status === "mastered"
                  ? {
                      label: "Mastered",
                      cls: "bg-emerald-500/20 text-emerald-300 border-emerald-500/40",
                    }
                  : ch.status === "learning"
                  ? { label: "Learning", cls: "bg-sky-500/15 text-sky-300 border-sky-500/35" }
                  : { label: "Unseen", cls: "bg-slate-800 text-slate-400 border-slate-700" };

              return (
                <div
                  key={ch.chapter_id}
                  className="p-3 rounded-lg bg-slate-900/70 border border-slate-800 space-y-2"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span
                          className={`px-2 py-0.5 rounded-md border text-[10px] font-bold shrink-0 ${badge.cls}`}
                        >
                          {badge.label}
                        </span>
                        <span className="text-xs font-semibold text-slate-100 truncate">
                          {ch.chapter_name}
                        </span>
                        <span className="text-[10px] text-slate-500 truncate">
                          {ch.study_name}
                        </span>
                      </div>
                      {ch.first_moves_san && (
                        <div className="text-[11px] font-mono text-slate-400 truncate mt-1">
                          {ch.first_moves_san}
                        </div>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      {ch.chapter_url && (
                        <a
                          href={ch.chapter_url}
                          target="_blank"
                          rel="noreferrer"
                          className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-400 hover:text-sky-300"
                          title="Open chapter on Lichess"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                        </a>
                      )}
                      <button
                        onClick={() =>
                          onLaunchTraining({
                            color,
                            studyId: ch.study_id,
                            chapterId: ch.chapter_id,
                            startFen: null,
                            opponentMode:
                              ch.status === "needs_work" || ch.status === "rusty"
                                ? "rusty"
                                : "realistic",
                          })
                        }
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-600/20 hover:bg-emerald-600/30 border border-emerald-500/40 text-emerald-300 text-xs font-semibold"
                      >
                        <Play className="w-3 h-3 fill-current" />
                        Spar
                      </button>
                    </div>
                  </div>

                  {/* Mini mastery bar + metrics */}
                  <div className="space-y-1">
                    <div className="h-1.5 rounded-full bg-slate-800 overflow-hidden">
                      <div
                        className={`h-full transition-all ${
                          ch.status === "needs_work"
                            ? "bg-rose-400"
                            : ch.status === "mastered"
                            ? "bg-emerald-400"
                            : "bg-sky-400"
                        }`}
                        style={{ width: `${ch.mastery_pct}%` }}
                      />
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400 tabular-nums">
                      <span>
                        Mastery <strong className="text-slate-200">{ch.mastery_pct.toFixed(0)}%</strong>{" "}
                        · {ch.seen_positions}/{ch.total_positions} positions seen
                        {ch.accuracy_pct !== null ? ` · ${ch.accuracy_pct}% acc` : ""}
                        {ch.total_attempts > 0 ? ` (${ch.total_attempts}x)` : ""}
                      </span>
                      <span className="inline-flex items-center gap-1 text-slate-500">
                        <Clock className="w-3 h-3" />
                        {formatTimeAgo(ch.last_seen_at)}
                        {ch.rounds_played > 0 ? ` · ${ch.rounds_played} rounds` : ""}
                      </span>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Recent Reviewed Rounds */}
      {data && data.recent_sessions.length > 0 && (
        <section className="p-4 rounded-xl bg-[#161d26] border border-slate-800 space-y-2.5">
          <h3 className="text-sm font-semibold text-slate-100">Recent Reviewed Rounds</h3>
          <div className="divide-y divide-slate-800/70 rounded-lg border border-slate-800 overflow-hidden">
            {data.recent_sessions.map((s) => (
              <div
                key={s.session_id}
                className="p-2.5 bg-slate-900/50 flex flex-wrap items-center justify-between gap-2 text-xs"
              >
                <div className="min-w-0 flex-1">
                  <div className="font-mono text-slate-200 truncate">{s.line_san}</div>
                  <div className="text-[11px] text-slate-400 flex flex-wrap items-center gap-2 mt-0.5">
                    {s.chapter_name && <span>{s.chapter_name}</span>}
                    <span>
                      Book {s.book_correct}/{s.book_correct + s.book_missed}
                    </span>
                    {s.avg_oob_cpl !== null && <span>OOB CPL {s.avg_oob_cpl}</span>}
                    <span className="text-slate-500">{formatTimeAgo(s.finished_at)}</span>
                  </div>
                </div>
                <div className="flex items-center gap-1.5 text-[10px] font-semibold shrink-0 tabular-nums">
                  {s.good_count > 0 && (
                    <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300">
                      ✓{s.good_count}
                    </span>
                  )}
                  {s.inaccuracy_count > 0 && (
                    <span className="px-1.5 py-0.5 rounded bg-yellow-500/15 text-yellow-300">
                      ?!{s.inaccuracy_count}
                    </span>
                  )}
                  {s.mistake_count > 0 && (
                    <span className="px-1.5 py-0.5 rounded bg-orange-500/20 text-orange-300">
                      ?{s.mistake_count}
                    </span>
                  )}
                  {s.blunder_count > 0 && (
                    <span className="px-1.5 py-0.5 rounded bg-rose-500/20 text-rose-300">
                      ??{s.blunder_count}
                    </span>
                  )}
                </div>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
