import { useEffect, useMemo, useState } from "react";
import { Chess } from "chess.js";
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Eye,
  Flag,
  Flame,
  Lightbulb,
  Loader2,
  Play,
  RotateCcw,
  Shuffle,
  Sparkles,
  Swords,
  Trophy,
  XCircle,
} from "lucide-react";
import { api } from "../api";
import { ChessBoard } from "../components/ChessBoard";
import { EvalBar } from "../components/EvalBar";
import { StatsPanel } from "../components/StatsPanel";
import { shouldIgnoreKeyEvent } from "../keyboard";
import { RepertoireView } from "./RepertoireView";
import { evaluateAndContribute, toEvalContribution } from "../engine/evalFlow";
import { getBrowserEngine } from "../engine/browserEngine";
import type {
  ArrowShape,
  Color,
  ConflictFocus,
  RepertoireSummary,
  ReviewedMove,
  SettingsData,
  StudyInfo,
  TrainingSessionState,
} from "../types";

interface TrainViewProps {
  studies: StudyInfo[];
  summary: RepertoireSummary | null;
  settings: SettingsData | null;
  conflictFocus?: ConflictFocus | null;
  onConflictFocusHandled?: () => void;
  onReviewConflicts: (color: Color) => void;
  onOpenSettings: () => void;
  onRefreshAll?: () => Promise<void>;
}

const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

export function TrainView({
  studies,
  summary,
  settings,
  conflictFocus,
  onConflictFocusHandled,
  onReviewConflicts,
  onOpenSettings,
  onRefreshAll,
}: TrainViewProps) {
  const defaultColor: Color = useMemo(() => {
    if (summary) {
      if (summary.black.total_edges > 0 && summary.white.total_edges === 0) return "black";
      if (summary.white.total_edges > 0 && summary.black.total_edges === 0) return "white";
    }
    return "white";
  }, [summary]);

  const [trainTab, setTrainTab] = useState<"sparring" | "overview" | "stats">("sparring");
  const conflictTotal = useMemo(
    () => (summary ? summary.white.conflicts + summary.black.conflicts : 0),
    [summary]
  );

  useEffect(() => {
    if (conflictFocus) setTrainTab("overview");
  }, [conflictFocus?.nonce]);
  const [quickStats, setQuickStats] = useState<{
    mastery_pct: number;
    daily_streak: number;
    problematic: number;
  } | null>(null);

  const [color, setColor] = useState<Color>(defaultColor);
  const [sparringColor, setSparringColor] = useState<Color | "random">("random");
  const [studyId, setStudyId] = useState<string>("");
  const [chapterId, setChapterId] = useState<string>("");
  const [customStartFen, setCustomStartFen] = useState<string | null>(null);
  const [opponentMode, setOpponentMode] = useState<"realistic" | "rusty">("rusty");
  const [includeGaps, setIncludeGaps] = useState(false);
  const [oobMoves, setOobMoves] = useState(settings?.out_of_book_moves ?? 3);
  const [sparringElo, setSparringElo] = useState(settings?.sparring_elo ?? 2000);

  const [session, setSession] = useState<TrainingSessionState | null>(null);
  const [optimisticMove, setOptimisticMove] = useState<{
    fen: string;
    lastMove: [string, string];
  } | null>(null);
  const [loading, setLoading] = useState(false);
  const [engineThinking, setEngineThinking] = useState(false);
  const [reviewing, setReviewing] = useState(false);
  const [reviewProgress, setReviewProgress] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [hintShapes, setHintShapes] = useState<ArrowShape[]>([]);
  const [hintText, setHintText] = useState<string | null>(null);
  const [reviewPly, setReviewPly] = useState<number | null>(null);

  useEffect(() => {
    if (settings) {
      setOobMoves(settings.out_of_book_moves);
      setSparringElo(settings.sparring_elo);
    }
  }, [settings]);

  // Refresh compact mastery / streak pill when color or round review changes
  useEffect(() => {
    let cancelled = false;
    api
      .getStats(color)
      .then((res) => {
        if (cancelled) return;
        setQuickStats({
          mastery_pct: res.overview.mastery_pct,
          daily_streak: res.overview.daily_streak,
          problematic: res.overview.problematic,
        });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [color, session?.review, session?.book_correct, session?.book_missed]);

  // Sync default color when summary first loads and no session exists
  useEffect(() => {
    if (!session && summary) {
      if (summary[color].total_edges === 0) {
        const other: Color = color === "white" ? "black" : "white";
        if (summary[other].total_edges > 0) setColor(other);
      }
    }
  }, [summary]);

  // Desktop arrow-key navigation through post-round review moves
  useEffect(() => {
    const moves = session?.review?.moves;
    if (trainTab !== "sparring" || !moves || moves.length === 0) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (shouldIgnoreKeyEvent(event, { allowOnButtons: true })) return;
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        setReviewPly((prev) => {
          const cur = prev ?? moves.length - 1;
          return Math.max(0, cur - 1);
        });
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        setReviewPly((prev) => {
          const cur = prev ?? moves.length - 1;
          return Math.min(moves.length - 1, cur + 1);
        });
      } else if (event.key === "Home") {
        event.preventDefault();
        setReviewPly(0);
      } else if (event.key === "End") {
        event.preventDefault();
        setReviewPly(moves.length - 1);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [trainTab, session?.review]);

  const studiesForColor = useMemo(
    () =>
      studies.filter(
        (s) => s.enabled && s.chapters.some((ch) => ch.color === color)
      ),
    [studies, color]
  );

  const chaptersForStudy = useMemo(() => {
    if (!studyId) return [];
    const st = studiesForColor.find((s) => s.study_id === studyId);
    return st ? st.chapters.filter((ch) => ch.color === color) : [];
  }, [studiesForColor, studyId, color]);

  const requestBrowserOpponent = async (state: TrainingSessionState) => {
    setEngineThinking(true);
    setError(null);
    try {
      const move = await getBrowserEngine().playSparringMove(
        state.full_fen,
        state.sparring_elo
      );
      const next = await api.submitOpponentMove(state.session_id, move);
      setSession(next);
      if (next.phase === "finished" && !next.review) {
        void runReview(next.session_id);
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? `Browser engine could not finish the out-of-book move: ${err.message}`
          : "Browser engine could not finish the out-of-book move."
      );
    } finally {
      setEngineThinking(false);
    }
  };

  const resolveSparringColor = (choice: Color | "random"): Color => {
    if (choice !== "random") return choice;
    const hasWhite = summary
      ? summary.white.user_positions > 0
      : studies.some((s) => s.enabled && s.chapters.some((ch) => ch.color === "white"));
    const hasBlack = summary
      ? summary.black.user_positions > 0
      : studies.some((s) => s.enabled && s.chapters.some((ch) => ch.color === "black"));
    if (hasWhite && !hasBlack) return "white";
    if (hasBlack && !hasWhite) return "black";
    return Math.random() < 0.5 ? "white" : "black";
  };

  const startNewSession = async (override?: {
    color?: Color;
    studyId?: string;
    chapterId?: string;
    startFen?: string | null;
    opponentMode?: "realistic" | "rusty";
  }) => {
    const c = override?.color ?? resolveSparringColor(sparringColor);
    const useRandomScope = !override?.color && sparringColor === "random";
    const sid = useRandomScope
      ? ""
      : override?.studyId !== undefined
      ? override.studyId
      : studyId;
    const cid = useRandomScope
      ? ""
      : override?.chapterId !== undefined
      ? override.chapterId
      : chapterId;
    const sfen = useRandomScope
      ? null
      : override?.startFen !== undefined
      ? override.startFen
      : customStartFen;
    const oppMode = override?.opponentMode ?? opponentMode;

    setColor(c);
    setLoading(true);
    setOptimisticMove(null);
    setError(null);
    setHintShapes([]);
    setHintText(null);
    setReviewPly(null);
    try {
      const res = await api.startTraining({
        color: c,
        study_id: sid || null,
        chapter_id: cid || null,
        start_fen: sfen || null,
        opponent_mode: oppMode,
        include_gaps: includeGaps,
        out_of_book_moves: oobMoves,
        sparring_elo: sparringElo,
      });
      setSession(res);
      if (res.awaiting_client_opponent_move) {
        await requestBrowserOpponent(res);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to start training");
    } finally {
      setLoading(false);
    }
  };

  const handleMove = async (uci: string, forceOutOfBook = false) => {
    if (!session || loading) return;

    // Apply move optimistically right away so Chessground never snaps the piece
    // back to its origin square while waiting for the backend/opponent reply.
    try {
      const chess = new Chess(session.full_fen);
      const mv = chess.move({
        from: uci.slice(0, 2),
        to: uci.slice(2, 4),
        promotion: uci.length > 4 ? uci[4] : undefined,
      });
      if (mv) {
        setOptimisticMove({
          fen: chess.fen(),
          lastMove: [uci.slice(0, 2), uci.slice(2, 4)],
        });
      }
    } catch {
      // ignore local parse issues; backend will validate
    }

    setLoading(true);
    setError(null);
    setHintShapes([]);
    setHintText(null);
    try {
      const next = await api.submitTrainingMove(session.session_id, uci, forceOutOfBook);
      setOptimisticMove(null);
      setSession(next);
      if (next.awaiting_client_opponent_move) {
        await requestBrowserOpponent(next);
      } else if (next.phase === "finished" && !next.review) {
        // Cloud-first review; any misses are evaluated by the browser engine.
        void runReview(next.session_id);
      }
    } catch (err) {
      setOptimisticMove(null);
      setError(err instanceof Error ? err.message : "Move failed");
    } finally {
      setLoading(false);
    }
  };

  const handleHint = async (reveal: boolean) => {
    if (!session) return;
    try {
      const h = await api.getTrainingHint(session.session_id);
      if (!h.available || !h.move_uci) {
        setHintText("No repertoire move recorded at this position.");
        return;
      }
      if (reveal) {
        const shapes: ArrowShape[] = [
          { orig: h.move_uci.slice(0, 2), dest: h.move_uci.slice(2, 4), brush: "green" },
          ...(h.arrows ?? []),
        ];
        setHintShapes(shapes);
        const allMoves =
          h.expected_sans && h.expected_sans.length > 1
            ? `Repertoire moves: ${h.expected_sans.join(" or ")}`
            : `Repertoire move: ${h.move_san}`;
        setHintText(
          `${allMoves}${h.comments?.length ? ` — ${h.comments.join(" ")}` : ""}`
        );
      } else if (h.from_square) {
        setHintShapes([{ orig: h.from_square, brush: "yellow" }]);
        setHintText(`Hint: try moving the piece on ${h.from_square}.`);
      }
    } catch {
      // ignore
    }
  };

  const runReview = async (sid?: string) => {
    const id = sid ?? session?.session_id;
    if (!id) return;
    setReviewing(true);
    setReviewProgress("Checking saved evaluations…");
    setError(null);
    try {
      const prepared = await api.prepareTrainingReview(id);
      let fallbackEvals = undefined;
      if (prepared.missing.length > 0) {
        const evaluated = await evaluateAndContribute(
          prepared.missing,
          settings?.browser_engine_seconds ?? 1,
          (_done, _total, label) => setReviewProgress(`${label}`),
          { skipCloudLookup: true }
        );
        fallbackEvals = Object.values(evaluated)
          .filter((item) => item.source === "client_wasm")
          .map(toEvalContribution);
      }
      setReviewProgress("Scoring your round…");
      const reviewed = await api.finishTrainingReview(id, fallbackEvals);
      setSession(reviewed);
      setReviewPly(reviewed.review?.moves.length ? reviewed.review.moves.length - 1 : null);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Review failed. Make sure the browser engine can load and retry."
      );
    } finally {
      setReviewing(false);
      setReviewProgress(null);
    }
  };

  // Determine board state (either live session or stepped review move)
  const activeReviewMove: ReviewedMove | null =
    session?.review && reviewPly !== null && session.review.moves[reviewPly]
      ? session.review.moves[reviewPly]
      : null;

  const displayFen = activeReviewMove
    ? `${activeReviewMove.to_fen} 0 1`
    : optimisticMove?.fen ??
      session?.full_fen ??
      (customStartFen ? `${customStartFen} 0 1` : START_FEN);

  const displayLastMove: [string, string] | null = activeReviewMove
    ? [activeReviewMove.uci.slice(0, 2), activeReviewMove.uci.slice(2, 4)]
    : optimisticMove?.lastMove ??
      (session?.last_move ? [session.last_move.from, session.last_move.to] : null);

  const displayShapes: ArrowShape[] = useMemo(() => {
    if (activeReviewMove) {
      const arr: ArrowShape[] = [];
      if (
        activeReviewMove.best_move_uci &&
        activeReviewMove.best_move_uci !== activeReviewMove.uci &&
        activeReviewMove.cpl >= 40
      ) {
        arr.push({
          orig: activeReviewMove.best_move_uci.slice(0, 2),
          dest: activeReviewMove.best_move_uci.slice(2, 4),
          brush: "blue",
        });
      }
      return arr;
    }
    if (hintShapes.length > 0) return hintShapes;
    if (session?.last_feedback?.kind === "correct" && session.last_feedback.arrows?.length) {
      return session.last_feedback.arrows;
    }
    return [];
  }, [activeReviewMove, hintShapes, session?.last_feedback]);

  const showEmptyBanner =
    summary !== null && summary.white.total_edges === 0 && summary.black.total_edges === 0;

  return (
    <div className="max-w-6xl mx-auto px-2 sm:px-4 pt-2 pb-24 md:py-5">
      {showEmptyBanner && (
        <div className="mb-3 p-4 rounded-xl bg-amber-500/10 border border-amber-500/30 flex items-center justify-between gap-3">
          <div className="text-sm text-amber-200">
            No studies yet — import your own or try the starter repertoire.
          </div>
          <button
            onClick={onOpenSettings}
            className="shrink-0 px-3 py-1.5 rounded-lg bg-amber-500 text-slate-950 font-semibold text-xs"
          >
            Import studies
          </button>
        </div>
      )}

      {/* Openings header + right-aligned sub-navigation (matches Tactics) */}
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-base sm:text-lg font-bold text-slate-100 flex items-center gap-2">
            <BookOpen className="w-4 h-4 sm:w-5 sm:h-5 text-emerald-400" />
            Openings
          </h1>
          <p className="hidden sm:block text-xs text-slate-400 mt-0.5">
            Spar your repertoire, inspect overlaps, and track mastery.
          </p>
        </div>

        <div className="inline-flex rounded-xl bg-[#161d26] border border-slate-800 p-1">
          <button
            onClick={() => setTrainTab("sparring")}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition ${
              trainTab === "sparring"
                ? "bg-emerald-500/20 text-emerald-300"
                : "text-slate-400 hover:text-slate-200"
            }`}
          >
            <Swords className="w-3.5 h-3.5" />
            <span>Sparring</span>
          </button>
          <button
            onClick={() => setTrainTab("overview")}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition ${
              trainTab === "overview"
                ? "bg-emerald-500/20 text-emerald-300"
                : "text-slate-400 hover:text-slate-200"
            }`}
          >
            <BookOpen className="w-3.5 h-3.5" />
            <span>Overview</span>
            {conflictTotal > 0 && (
              <span className="px-1.5 py-0.2 rounded-full bg-rose-500/25 text-rose-300 text-[10px] font-bold">
                {conflictTotal}
              </span>
            )}
          </button>
          <button
            onClick={() => setTrainTab("stats")}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition ${
              trainTab === "stats"
                ? "bg-emerald-500/20 text-emerald-300"
                : "text-slate-400 hover:text-slate-200"
            }`}
          >
            <Trophy className="w-3.5 h-3.5" />
            <span>Stats &amp; Mastery</span>
            {quickStats && quickStats.problematic > 0 && (
              <span className="px-1.5 py-0.2 rounded-full bg-rose-500/25 text-rose-300 text-[10px] font-bold">
                {quickStats.problematic}
              </span>
            )}
          </button>
        </div>
      </div>

      {conflictTotal > 0 && trainTab !== "overview" && summary && (
        <div className="mb-3 p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-start gap-2 min-w-0">
            <AlertTriangle className="w-4 h-4 text-rose-300 shrink-0 mt-0.5" />
            <div className="min-w-0">
              <p className="text-xs font-semibold text-rose-200">
                {conflictTotal} repertoire conflict{conflictTotal === 1 ? "" : "s"}
              </p>
              <p className="text-[11px] text-rose-200/75">
                Your merged repertoire suggests multiple moves for your side in the same
                position. Open the conflict inspector to see the exact line and source chapters.
              </p>
            </div>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {(["white", "black"] as const)
              .filter((c) => summary[c].conflicts > 0)
              .map((c) => (
                <button
                  key={c}
                  onClick={() => onReviewConflicts(c)}
                  className="px-2.5 py-1.5 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 border border-rose-500/40 text-[11px] font-semibold text-rose-200 capitalize"
                >
                  Review {c} ({summary[c].conflicts})
                </button>
              ))}
          </div>
        </div>
      )}

      {trainTab === "overview" ? (
        <RepertoireView
          studies={studies}
          summary={summary}
          settings={settings}
          embedded
          conflictFocus={conflictFocus}
          onConflictFocusHandled={onConflictFocusHandled}
          onRefreshSummary={onRefreshAll}
          onTrainFromPosition={(nextColor, startFen, nextStudyId) => {
            setColor(nextColor);
            setSparringColor(nextColor);
            setStudyId(nextStudyId ?? "");
            setChapterId("");
            setCustomStartFen(startFen);
            setTrainTab("sparring");
            void startNewSession({
              color: nextColor,
              studyId: nextStudyId ?? "",
              chapterId: "",
              startFen,
            });
          }}
        />
      ) : trainTab === "stats" ? (
        <StatsPanel
          color={color}
          onColorChange={setColor}
          onLaunchTraining={(opts) => {
            setColor(opts.color);
            setSparringColor(opts.color);
            setStudyId(opts.studyId ?? "");
            setChapterId(opts.chapterId ?? "");
            setCustomStartFen(opts.startFen ?? null);
            if (opts.opponentMode) setOpponentMode(opts.opponentMode);
            setTrainTab("sparring");
            void startNewSession({
              color: opts.color,
              studyId: opts.studyId ?? "",
              chapterId: opts.chapterId ?? "",
              startFen: opts.startFen ?? null,
              opponentMode: opts.opponentMode ?? opponentMode,
            });
          }}
        />
      ) : (
      <div className="grid grid-cols-1 md:grid-cols-[420px_minmax(0,1fr)] lg:grid-cols-[500px_minmax(0,1fr)] gap-4 items-start">
        {/* Left Column: Board & Quick Actions */}
        <div className="min-w-0 w-full space-y-2.5">
          {/* Compact Status Bar above board */}
          <div className="board-frame flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              {session ? (
                <>
                  <span
                    className={`px-2.5 py-0.5 rounded-full text-xs font-semibold ${
                      session.phase === "in_book"
                        ? "bg-emerald-500/15 text-emerald-300 border border-emerald-500/30"
                        : session.phase === "out_of_book"
                        ? "bg-sky-500/15 text-sky-300 border border-sky-500/30"
                        : "bg-purple-500/15 text-purple-300 border border-purple-500/30"
                    }`}
                  >
                    {session.phase === "in_book"
                      ? "In Book"
                      : session.phase === "out_of_book"
                      ? `Out of Book ${session.out_of_book_user_moves}/${session.out_of_book_limit}`
                      : "Round Finished"}
                  </span>
                  <span className="text-xs text-slate-400 tabular-nums">
                    <span className="text-emerald-400 font-semibold">{session.book_correct}✓</span>{" "}
                    <span className="text-rose-400 font-semibold">{session.book_missed}✗</span>
                  </span>
                </>
              ) : (
                <span className="text-sm font-semibold text-slate-200">Opening Sparring</span>
              )}
            </div>
          </div>

          {activeReviewMove && (
            <EvalBar
              cp={activeReviewMove.eval_cp_white}
              mate={activeReviewMove.eval_mate_white}
              label={activeReviewMove.eval_after}
              orientation={session?.color ?? color}
            />
          )}

          <div className="relative board-frame">
            <div className={!session ? "opacity-40 grayscale" : ""}>
              <ChessBoard
                fen={displayFen}
                orientation={session?.color ?? color}
                interactive={Boolean(session && session.phase !== "finished" && !loading && !engineThinking && !activeReviewMove)}
                movableColor={session?.color ?? "none"}
                legalDests={session?.legal_dests}
                lastMove={displayLastMove}
                check={Boolean(!activeReviewMove && session?.in_check)}
                shapes={displayShapes}
                onMove={(uci) => void handleMove(uci, false)}
              />
            </div>
            {!session && (
              <button
                onClick={() => void startNewSession()}
                disabled={loading}
                className="absolute inset-0 z-20 rounded-lg bg-slate-950/70 backdrop-blur-[2px] flex flex-col items-center justify-center gap-2 px-5 text-center transition hover:bg-slate-950/60 disabled:opacity-80"
                aria-label="Start opening sparring"
              >
                <span className="w-14 h-14 sm:w-16 sm:h-16 rounded-2xl bg-emerald-500/15 border border-emerald-500/40 flex items-center justify-center">
                  {loading ? (
                    <Loader2 className="w-7 h-7 sm:w-8 sm:h-8 text-emerald-300 animate-spin" />
                  ) : (
                    <Swords className="w-7 h-7 sm:w-8 sm:h-8 text-emerald-300" />
                  )}
                </span>
                <span className="text-base sm:text-lg font-bold text-slate-100">
                  {loading ? "Starting round…" : "Tap to start"}
                </span>
                <span className="text-[11px] text-slate-400 max-w-[260px]">
                  {loading
                    ? "Preparing your next sparring line."
                    : sparringColor === "random"
                    ? opponentMode === "rusty"
                      ? "Random color, targeting your missed and rusty lines."
                      : "Random color, weighted by Lichess Explorer frequency."
                    : `${sparringColor === "white" ? "White" : "Black"} repertoire · ${
                        opponentMode === "rusty" ? "targeting rusty lines" : "realistic frequency"
                      }.`}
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

          {/* Action buttons right below board */}
          {session && (
            <div className="board-frame flex flex-wrap items-center gap-2">
              {session.phase === "in_book" && (
                <>
                  <button
                    onClick={() => void handleHint(false)}
                    className="flex-1 min-w-[82px] flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-medium text-slate-200"
                  >
                    <Lightbulb className="w-3.5 h-3.5 text-amber-400" />
                    Hint
                  </button>
                  <button
                    onClick={() => void handleHint(true)}
                    className="flex-1 min-w-[82px] flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-medium text-slate-200"
                  >
                    <Eye className="w-3.5 h-3.5 text-emerald-400" />
                    Reveal
                  </button>
                </>
              )}
              {session.phase !== "finished" && (
                <button
                  onClick={() => void runReview()}
                  disabled={reviewing}
                  className="flex-1 min-w-[120px] flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg bg-sky-600/20 hover:bg-sky-600/30 border border-sky-500/40 text-xs font-semibold text-sky-300"
                >
                  <Flag className="w-3.5 h-3.5" />
                  {reviewing ? "Analyzing..." : "Finish & Review"}
                </button>
              )}
              <button
                onClick={() => void startNewSession()}
                disabled={loading}
                className="flex-1 min-w-[110px] flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-slate-950 transition"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Next Round
              </button>
            </div>
          )}
        </div>

        {/* Right Column: Setup / Feedback / Annotations / Post-Round Review */}
        <div className="min-w-0 w-full space-y-3">
          {error && (
            <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-300">
              {error}
            </div>
          )}

          {/* Hint banner */}
          {hintText && (
            <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-xs text-amber-200">
              {hintText}
            </div>
          )}

          {/* Live Feedback Card */}
          {session?.last_feedback && !session.review && (
            <div
              className={`p-3.5 rounded-xl border space-y-2 ${
                session.last_feedback.kind === "correct"
                  ? "bg-emerald-500/10 border-emerald-500/30"
                  : session.last_feedback.kind === "wrong"
                  ? "bg-rose-500/10 border-rose-500/30"
                  : "bg-sky-500/10 border-sky-500/30"
              }`}
            >
              <div className="flex items-center gap-2 text-sm font-semibold">
                {session.last_feedback.kind === "correct" && (
                  <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                )}
                {session.last_feedback.kind === "wrong" && (
                  <XCircle className="w-4 h-4 text-rose-400 shrink-0" />
                )}
                {session.last_feedback.kind === "out_of_book" && (
                  <Sparkles className="w-4 h-4 text-sky-400 shrink-0" />
                )}
                <span className="text-slate-100">{session.last_feedback.message}</span>
              </div>

              {session.last_feedback.kind === "wrong" && session.last_feedback.played_uci && (
                <div className="flex flex-wrap gap-2 pt-1">
                  <button
                    onClick={() => void handleHint(true)}
                    className="px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-emerald-300 border border-slate-700"
                  >
                    Reveal Answer
                  </button>
                  <button
                    onClick={() =>
                      session.last_feedback?.played_uci &&
                      void handleMove(session.last_feedback.played_uci, true)
                    }
                    className="px-2.5 py-1.5 rounded-lg bg-sky-600/20 hover:bg-sky-600/30 text-xs text-sky-300 border border-sky-500/40"
                  >
                    Play {session.last_feedback.played_san} Out of Book Anyway
                  </button>
                </div>
              )}
            </div>
          )}

          {/* Recent Study Notes Queue (last 3 annotated moves, both yours and opponent's, clearly labeled!) */}
          {session && !session.review && (() => {
            const annotated = session.history
              .filter((m) => m.comments && m.comments.length > 0)
              .slice(-3);
            if (annotated.length === 0) return null;
            return (
              <div className="p-3.5 rounded-xl bg-[#161d26] border border-slate-800 space-y-2">
                <div className="text-[10px] uppercase tracking-wider text-slate-400 font-semibold">
                  Recent Study Notes
                </div>
                <div className="space-y-2">
                  {annotated.map((m, idx) => {
                    const isLatest = idx === annotated.length - 1;
                    const isOldest = annotated.length === 3 && idx === 0;
                    const moveNum = Math.ceil(m.ply / 2);
                    const moveLabel = `${moveNum}${m.ply % 2 === 1 ? "." : "..."} ${m.san}`;
                    const isUser = m.actor === "user";
                    return (
                      <div
                        key={m.ply}
                        className={`p-2.5 rounded-lg border text-xs leading-relaxed transition ${
                          isLatest
                            ? isUser
                              ? "bg-emerald-500/10 border-emerald-500/35 text-slate-100"
                              : "bg-sky-500/10 border-sky-500/35 text-slate-100"
                            : isOldest
                            ? "bg-slate-900/40 border-slate-800/70 text-slate-400 opacity-60"
                            : "bg-slate-900/60 border-slate-800 text-slate-300 opacity-80"
                        }`}
                      >
                        <div className="flex items-center gap-1.5 mb-1">
                          <span
                            className={`px-1.5 py-0.5 rounded font-mono text-[11px] font-bold ${
                              isUser
                                ? "bg-emerald-500/20 text-emerald-300"
                                : "bg-amber-500/15 text-amber-300"
                            }`}
                          >
                            {moveLabel}
                          </span>
                          <span className="text-[10px] uppercase tracking-wide text-slate-400 font-medium">
                            {isUser ? "You" : "Opponent"}
                          </span>
                          {isLatest && (
                            <span className="ml-auto text-[10px] text-slate-400">Latest</span>
                          )}
                        </div>
                        <div>{m.comments.join(" ")}</div>
                      </div>
                    );
                  })}
                </div>
              </div>
            );
          })()}

          {/* Browser-engine out-of-book turn */}
          {engineThinking && (
            <div className="p-3 rounded-xl bg-sky-500/10 border border-sky-500/30 text-xs text-sky-300 animate-pulse">
              Thinking…
            </div>
          )}

          {/* Reviewing spinner */}
          {reviewing && (
            <div className="p-4 rounded-xl bg-[#161d26] border border-sky-500/30 text-xs text-sky-300 animate-pulse">
              {reviewProgress ?? "Preparing the round review…"}
            </div>
          )}

          {/* Post-Round Review Panel */}
          {session?.review && (
            <div className="p-4 rounded-xl bg-[#161d26] border border-slate-800 space-y-3">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h3 className="text-sm font-semibold text-slate-100">
                    {session.review.verdict || session.review.summary}
                  </h3>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Tap any move below to inspect it on the board (blue arrow = best move).
                  </p>
                </div>
                {session.review.final_eval && (
                  <span className="px-2.5 py-1 rounded-lg bg-slate-800 text-xs font-bold text-slate-100 tabular-nums shrink-0">
                    {session.review.final_eval}
                  </span>
                )}
              </div>

              <div className="grid grid-cols-3 gap-2 text-center">
                <div className="p-2 rounded-lg bg-slate-900/70 border border-slate-800">
                  <div className="text-[10px] text-slate-400 uppercase">Book</div>
                  <div className="text-sm font-bold text-emerald-400">
                    {session.review.book_correct}/{session.review.book_correct + session.review.book_missed}
                  </div>
                </div>
                <div className="p-2 rounded-lg bg-slate-900/70 border border-slate-800">
                  <div className="text-[10px] text-slate-400 uppercase">Post-book CPL</div>
                  <div className="text-sm font-bold text-sky-300 tabular-nums">
                    {session.review.avg_oob_cpl !== null ? session.review.avg_oob_cpl : "—"}
                  </div>
                </div>
                <div className="p-2 rounded-lg bg-slate-900/70 border border-slate-800">
                  <div className="text-[10px] text-slate-400 uppercase">Total Avg CPL</div>
                  <div className="text-sm font-bold text-slate-200 tabular-nums">
                    {session.review.avg_total_cpl !== null ? session.review.avg_total_cpl : "—"}
                  </div>
                </div>
              </div>

              {/* Move Quality Breakdown (Your Moves) */}
              {(() => {
                const userMoves = session.review.moves.filter((m) => m.actor === "user");
                const goodCnt = userMoves.filter((m) => m.tag === "good").length;
                const inaccCnt = userMoves.filter((m) => m.tag === "inaccuracy").length;
                const mistCnt = userMoves.filter((m) => m.tag === "mistake").length;
                const blundCnt = userMoves.filter((m) => m.tag === "blunder").length;
                return (
                  <div className="flex flex-wrap items-center justify-center gap-2 text-[11px]">
                    <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 font-medium tabular-nums">
                      ✓ {goodCnt} Good
                    </span>
                    {inaccCnt > 0 && (
                      <span className="px-2 py-0.5 rounded-full bg-yellow-500/15 border border-yellow-500/35 text-yellow-300 font-medium tabular-nums">
                        ?! {inaccCnt} Inacc.
                      </span>
                    )}
                    {mistCnt > 0 && (
                      <span className="px-2 py-0.5 rounded-full bg-orange-500/20 border border-orange-500/40 text-orange-300 font-medium tabular-nums">
                        ? {mistCnt} Mistake{mistCnt > 1 ? "s" : ""}
                      </span>
                    )}
                    {blundCnt > 0 && (
                      <span className="px-2 py-0.5 rounded-full bg-rose-500/20 border border-rose-500/45 text-rose-300 font-medium tabular-nums">
                        ?? {blundCnt} Blunder{blundCnt > 1 ? "s" : ""}
                      </span>
                    )}
                  </div>
                );
              })()}

              {/* Selected review move detail */}
              {activeReviewMove && (() => {
                const isUser = activeReviewMove.actor === "user";
                const tagBadge =
                  activeReviewMove.tag === "blunder"
                    ? { text: "?? Blunder", cls: "bg-rose-500/20 border-rose-500/45 text-rose-300" }
                    : activeReviewMove.tag === "mistake"
                    ? { text: "? Mistake", cls: "bg-orange-500/20 border-orange-500/40 text-orange-300" }
                    : activeReviewMove.tag === "inaccuracy"
                    ? { text: "?! Inaccuracy", cls: "bg-yellow-500/15 border-yellow-500/35 text-yellow-300" }
                    : { text: "✓ Good", cls: "bg-emerald-500/15 border-emerald-500/35 text-emerald-300" };
                return (
                  <div className="p-3 rounded-lg bg-slate-900/80 border border-slate-700/80 text-xs space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 flex-wrap min-w-0">
                        <span className="font-semibold text-slate-100">
                          {Math.ceil(activeReviewMove.ply / 2)}
                          {activeReviewMove.ply % 2 === 1 ? "." : "..."} {activeReviewMove.san}
                        </span>
                        <span
                          className={`px-1.5 py-0.5 rounded border text-[10px] font-semibold ${tagBadge.cls} ${
                            isUser ? "" : "opacity-65"
                          }`}
                        >
                          {tagBadge.text}
                        </span>
                        <span className="text-slate-400 font-normal">
                          ({isUser ? "You" : "Opponent"} ·{" "}
                          {activeReviewMove.in_book ? "Book" : "Out of book"})
                        </span>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          onClick={() =>
                            setReviewPly((p) => (p !== null && p > 0 ? p - 1 : p))
                          }
                          disabled={reviewPly === null || reviewPly <= 0}
                          className="p-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 disabled:opacity-35"
                          title="Previous move"
                        >
                          <ChevronLeft className="w-3.5 h-3.5" />
                        </button>
                        <button
                          onClick={() =>
                            setReviewPly((p) =>
                              p !== null && p < session.review!.moves.length - 1 ? p + 1 : p
                            )
                          }
                          disabled={
                            reviewPly === null || reviewPly >= session.review.moves.length - 1
                          }
                          className="p-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 disabled:opacity-35"
                          title="Next move"
                        >
                          <ChevronRight className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                    <div className="flex items-center justify-between gap-2 text-[11px] text-slate-400">
                      <span className="font-mono text-slate-300">
                        Eval: {activeReviewMove.eval_before} → {activeReviewMove.eval_after}
                      </span>
                      {activeReviewMove.cpl >= 30 && (
                        <span className="tabular-nums">-{activeReviewMove.cpl} cp</span>
                      )}
                    </div>
                    {activeReviewMove.cpl >= 30 && activeReviewMove.best_move_san && (
                      <div className="text-sky-300">
                        Best was <strong>{activeReviewMove.best_move_san}</strong>
                        {activeReviewMove.best_pv_san && (
                          <span className="text-slate-400"> · {activeReviewMove.best_pv_san}</span>
                        )}
                      </div>
                    )}
                    {activeReviewMove.comments.length > 0 && (
                      <div className="text-emerald-300/90 pt-1">
                        Note: {activeReviewMove.comments.join(" ")}
                      </div>
                    )}
                  </div>
                );
              })()}

              {/* Interactive Move List */}
              <div className="max-h-64 overflow-y-auto divide-y divide-slate-800/70 rounded-lg border border-slate-800">
                {session.review.moves.map((m, idx) => {
                  const isSel = reviewPly === idx;
                  const isUser = m.actor === "user";

                  const userAccent =
                    m.tag === "blunder"
                      ? "border-l-rose-500"
                      : m.tag === "mistake"
                      ? "border-l-orange-400"
                      : m.tag === "inaccuracy"
                      ? "border-l-yellow-400"
                      : "border-l-emerald-500";

                  const userRowBg = isSel
                    ? "bg-slate-700/70"
                    : m.tag === "blunder"
                    ? "bg-rose-500/8 hover:bg-rose-500/15"
                    : m.tag === "mistake"
                    ? "bg-orange-500/8 hover:bg-orange-500/15"
                    : m.tag === "inaccuracy"
                    ? "bg-yellow-500/6 hover:bg-yellow-500/12"
                    : "hover:bg-slate-800/60";

                  const oppRowBg = isSel
                    ? "bg-slate-700/60"
                    : "bg-slate-900/35 hover:bg-slate-800/50";

                  return (
                    <button
                      key={idx}
                      onClick={() => setReviewPly(idx)}
                      className={`w-full px-3 py-2 flex items-center justify-between gap-2 text-xs transition border-l-3 ${
                        isUser
                          ? `${userAccent} ${userRowBg} text-slate-100`
                          : `border-l-transparent ${oppRowBg} text-slate-400`
                      }`}
                    >
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="text-slate-500 w-7 text-left tabular-nums shrink-0">
                          {Math.ceil(m.ply / 2)}
                          {m.ply % 2 === 1 ? "." : "..."}
                        </span>
                        <span className={`font-mono ${isUser ? "font-bold text-slate-100" : "font-medium text-slate-400"}`}>
                          {m.san}
                        </span>
                        <span
                          className={`text-[10px] px-1.5 py-0.5 rounded shrink-0 ${
                            m.in_book
                              ? isUser
                                ? "bg-emerald-500/15 text-emerald-300"
                                : "bg-slate-800/80 text-slate-500"
                              : isUser
                              ? "bg-sky-500/15 text-sky-300"
                              : "bg-slate-800/80 text-slate-500"
                          }`}
                        >
                          {m.in_book ? "book" : "oob"}
                        </span>
                      </div>

                      <div className="flex items-center gap-2 tabular-nums shrink-0">
                        {isUser ? (
                          m.tag === "blunder" ? (
                            <span className="px-1.5 py-0.5 rounded bg-rose-500/20 border border-rose-500/45 text-rose-300 text-[10px] font-bold">
                              ?? Blunder (-{m.cpl})
                            </span>
                          ) : m.tag === "mistake" ? (
                            <span className="px-1.5 py-0.5 rounded bg-orange-500/20 border border-orange-500/40 text-orange-300 text-[10px] font-bold">
                              ? Mistake (-{m.cpl})
                            </span>
                          ) : m.tag === "inaccuracy" ? (
                            <span className="px-1.5 py-0.5 rounded bg-yellow-500/15 border border-yellow-500/35 text-yellow-300 text-[10px] font-semibold">
                              ?! Inacc. (-{m.cpl})
                            </span>
                          ) : (
                            <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-[10px] font-semibold">
                              ✓ Good
                            </span>
                          )
                        ) : m.tag !== "good" ? (
                          <span
                            className={`text-[10px] font-medium opacity-70 ${
                              m.tag === "blunder"
                                ? "text-rose-400"
                                : m.tag === "mistake"
                                ? "text-orange-400"
                                : "text-yellow-400"
                            }`}
                          >
                            {m.tag === "blunder"
                              ? "??"
                              : m.tag === "mistake"
                              ? "?"
                              : "?!"}{" "}
                            -{m.cpl}
                          </span>
                        ) : null}
                        <span className={`w-10 text-right font-mono ${isUser ? "text-slate-300" : "text-slate-500"}`}>
                          {m.eval_after}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Compact Move Line History while playing */}
          {session && !session.review && session.history.length > 0 && (
            <div className="p-3 rounded-xl bg-[#161d26] border border-slate-800">
              <div className="text-[11px] text-slate-400 mb-1">Moves played</div>
              <div className="text-xs font-mono text-slate-200 leading-relaxed">
                {session.line_san}
              </div>
            </div>
          )}

          {/* Always-visible Sparring Setup (top when idle, below feedback during a round) */}
          <div className="p-4 rounded-xl bg-[#161d26] border border-slate-800 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-slate-100">Sparring Setup</h2>
              <div className="flex items-center gap-2">
                {customStartFen && (
                  <button
                    onClick={() => setCustomStartFen(null)}
                    className="text-[11px] text-amber-400 hover:underline"
                  >
                    Clear start position
                  </button>
                )}
                {quickStats && (
                  <button
                    onClick={() => setTrainTab("stats")}
                    className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-900/80 hover:bg-slate-800 border border-slate-700/80 text-[11px] transition"
                    title="View mastery stats & trouble spots"
                  >
                    <span className="inline-flex items-center gap-1 text-amber-300 font-semibold tabular-nums">
                      <Flame className="w-3 h-3 text-amber-400" />
                      {quickStats.daily_streak}d
                    </span>
                    <span className="text-slate-600">·</span>
                    <span className="text-emerald-300 font-semibold tabular-nums capitalize">
                      {color} {quickStats.mastery_pct.toFixed(0)}%
                    </span>
                  </button>
                )}
              </div>
            </div>

            {/* Color selector: White, Black, or Random */}
            <div className="grid grid-cols-3 gap-2">
              {(["white", "black"] as const).map((c) => (
                <button
                  key={c}
                  onClick={() => {
                    setSparringColor(c);
                    setColor(c);
                    setStudyId("");
                    setChapterId("");
                    setCustomStartFen(null);
                  }}
                  className={`py-2 px-2 rounded-lg text-xs font-semibold border transition flex items-center justify-center gap-1.5 ${
                    sparringColor === c
                      ? "bg-emerald-500/15 border-emerald-500/50 text-emerald-300"
                      : "bg-slate-900/60 border-slate-700/80 text-slate-400 hover:text-slate-200"
                  }`}
                >
                  <span>{c === "white" ? "♔" : "♚"}</span>
                  <span className="capitalize">{c}</span>
                  {summary && (
                    <span className="text-[10px] opacity-75">
                      ({summary[c].user_positions})
                    </span>
                  )}
                </button>
              ))}
              <button
                onClick={() => {
                  setSparringColor("random");
                  setStudyId("");
                  setChapterId("");
                  setCustomStartFen(null);
                }}
                className={`py-2 px-2 rounded-lg text-xs font-semibold border transition flex items-center justify-center gap-1.5 ${
                  sparringColor === "random"
                    ? "bg-emerald-500/15 border-emerald-500/50 text-emerald-300"
                    : "bg-slate-900/60 border-slate-700/80 text-slate-400 hover:text-slate-200"
                }`}
              >
                <Shuffle className="w-3.5 h-3.5" />
                <span>Random</span>
              </button>
            </div>

            {/* Study & Chapter scope */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <div>
                <label className="block text-[11px] text-slate-400 mb-1">Study Scope</label>
                <select
                  value={sparringColor === "random" ? "" : studyId}
                  onChange={(e) => {
                    setStudyId(e.target.value);
                    setChapterId("");
                  }}
                  disabled={sparringColor === "random"}
                  className="w-full bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-2 text-xs text-slate-100 disabled:opacity-50"
                >
                  <option value="">
                    {sparringColor === "random"
                      ? "All studies (random color)"
                      : `All ${sparringColor} studies`}
                  </option>
                  {sparringColor !== "random" &&
                    studiesForColor.map((s) => (
                      <option key={s.study_id} value={s.study_id}>
                        {s.name} ({s.chapter_count} ch)
                      </option>
                    ))}
                </select>
              </div>

              <div>
                <label className="block text-[11px] text-slate-400 mb-1">Chapter (optional)</label>
                <select
                  value={sparringColor === "random" ? "" : chapterId}
                  onChange={(e) => setChapterId(e.target.value)}
                  disabled={sparringColor === "random" || !studyId}
                  className="w-full bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-2 text-xs text-slate-100 disabled:opacity-50"
                >
                  <option value="">All chapters</option>
                  {sparringColor !== "random" &&
                    chaptersForStudy.map((ch) => (
                      <option key={ch.chapter_id} value={ch.chapter_id}>
                        {ch.name}
                      </option>
                    ))}
                </select>
              </div>
            </div>

            {/* Opponent mode */}
            <div>
              <label className="block text-[11px] text-slate-400 mb-1">Opponent Move Sampling</label>
              <div className="grid grid-cols-2 gap-2">
                <button
                  onClick={() => setOpponentMode("realistic")}
                  className={`py-2 px-2.5 rounded-lg text-xs border transition ${
                    opponentMode === "realistic"
                      ? "bg-sky-500/15 border-sky-500/50 text-sky-300 font-semibold"
                      : "bg-slate-900/60 border-slate-700/80 text-slate-400"
                  }`}
                >
                  Realistic (Explorer %)
                </button>
                <button
                  onClick={() => setOpponentMode("rusty")}
                  className={`py-2 px-2.5 rounded-lg text-xs border transition ${
                    opponentMode === "rusty"
                      ? "bg-amber-500/15 border-amber-500/50 text-amber-300 font-semibold"
                      : "bg-slate-900/60 border-slate-700/80 text-slate-400"
                  }`}
                >
                  Target Missed / Rusty
                </button>
              </div>
            </div>

            {/* Out-of-book & Elo sliders */}
            <div className="grid grid-cols-2 gap-3 pt-1">
              <div>
                <div className="flex justify-between text-[11px] text-slate-400 mb-1">
                  <span>Out-of-book moves</span>
                  <span className="font-semibold text-slate-200">{oobMoves}</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={10}
                  value={oobMoves}
                  onChange={(e) => setOobMoves(Number(e.target.value))}
                  className="w-full accent-emerald-500"
                />
              </div>
              <div>
                <div className="flex justify-between text-[11px] text-slate-400 mb-1">
                  <span>Sparring Elo</span>
                  <span className="font-semibold text-slate-200">{sparringElo}</span>
                </div>
                <input
                  type="range"
                  min={1500}
                  max={2500}
                  step={50}
                  value={sparringElo}
                  onChange={(e) => setSparringElo(Number(e.target.value))}
                  className="w-full accent-sky-500"
                />
              </div>
            </div>

            <label className="flex items-start gap-2 text-xs text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={includeGaps}
                onChange={(e) => setIncludeGaps(e.target.checked)}
                className="mt-0.5 rounded accent-emerald-500"
              />
              <span>
                <span className="block">Allow unprepared opponent moves</span>
                <span className="block text-[11px] text-slate-500">
                  Opponent may play popular Explorer moves (≥4%) outside your studies.
                </span>
              </span>
            </label>

            <button
              onClick={() => void startNewSession()}
              disabled={loading}
              className="w-full py-2.5 px-4 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-sm flex items-center justify-center gap-2 transition disabled:opacity-60"
            >
              <Play className="w-4 h-4 fill-current" />
              {loading ? "Starting..." : session ? "Start New Round" : "Start Sparring"}
            </button>
          </div>
        </div>
      </div>
      )}
    </div>
  );
}
