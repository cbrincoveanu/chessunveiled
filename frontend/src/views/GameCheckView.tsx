import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  CloudDownload,
  ExternalLink,
  FileSearch,
  SkipBack,
  Target,
} from "lucide-react";
import { api } from "../api";
import { ChessBoard } from "../components/ChessBoard";
import { computeCpl, evaluateAndContribute } from "../engine/evalFlow";
import { shouldIgnoreKeyEvent } from "../keyboard";
import type {
  ArrowShape,
  BatchGameCheckResult,
  BatchGameSummary,
  Color,
  GameCheckResult,
  SettingsData,
} from "../types";

interface GameCheckViewProps {
  settings: SettingsData | null;
}

const START_FULL_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

export function GameCheckView({ settings }: GameCheckViewProps) {
  const [mode, setMode] = useState<"lichess" | "study" | "pgn">("lichess");

  // Single PGN mode
  const [pgn, setPgn] = useState("");
  const [colorChoice, setColorChoice] = useState<"auto" | Color>("auto");
  const [evaluateDev, setEvaluateDev] = useState(true);

  // Lichess Recent Games mode
  const [username, setUsername] = useState(settings?.lichess_username ?? "");
  const [maxGames, setMaxGames] = useState(20);
  const [perfPreset, setPerfPreset] = useState<"rapid_classical" | "with_blitz">(
    "rapid_classical"
  );

  // OTB Lichess Study mode
  const [otbStudyInput, setOtbStudyInput] = useState(settings?.otb_study_id ?? "");
  const [studyColor, setStudyColor] = useState<"auto" | Color>("auto");

  const [batchLoading, setBatchLoading] = useState(false);
  const [batchResult, setBatchResult] = useState<BatchGameCheckResult | null>(null);
  const [selectedGameIdx, setSelectedGameIdx] = useState<number | null>(null);

  const [loading, setLoading] = useState(false);
  const [evalLoading, setEvalLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<GameCheckResult | null>(null);
  const [currentIdx, setCurrentIdx] = useState<number>(-1);
  const [showBeforeDev, setShowBeforeDev] = useState(false);

  useEffect(() => {
    if (settings?.lichess_username && !username) setUsername(settings.lichess_username);
    if (settings?.otb_study_id && !otbStudyInput) setOtbStudyInput(settings.otb_study_id);
  }, [settings]);

  // Desktop arrow-key navigation through game review moves
  useEffect(() => {
    if (!result) return;
    const maxIdx = result.moves.length - 1;
    const onKeyDown = (event: KeyboardEvent) => {
      if (shouldIgnoreKeyEvent(event, { allowOnButtons: true })) return;
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        setShowBeforeDev(false);
        setCurrentIdx((idx) => Math.max(-1, idx - 1));
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        setShowBeforeDev(false);
        setCurrentIdx((idx) => Math.min(maxIdx, idx + 1));
      } else if (event.key === "Home") {
        event.preventDefault();
        setShowBeforeDev(false);
        setCurrentIdx(-1);
      } else if (event.key === "End") {
        event.preventDefault();
        setShowBeforeDev(false);
        setCurrentIdx(maxIdx);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [result]);

  const enrichDeviation = async (base: GameCheckResult) => {
    if (!evaluateDev || !base.deviation) return base;
    const deviation = base.deviation;
    setEvalLoading(true);
    try {
      const evals = await evaluateAndContribute(
        [deviation.from_fen, deviation.to_fen],
        settings?.browser_engine_seconds ?? 1
      );
      const before = evals[deviation.from_fen];
      const after = evals[deviation.to_fen];
      if (!before || !after) return base;
      const enriched: GameCheckResult = {
        ...base,
        deviation: {
          ...deviation,
          eval_before: before.label,
          eval_after_played: after.label,
          played_cpl: computeCpl(before, after, deviation.mover_color),
          best_move_san: before.best_move_san,
          best_move_uci: before.best_move_uci,
          eval_pending: false,
        },
      };
      setResult(enriched);
      return enriched;
    } catch (err) {
      setError(
        err instanceof Error
          ? `Could not evaluate the deviation: ${err.message}`
          : "Could not evaluate the deviation."
      );
      return base;
    } finally {
      setEvalLoading(false);
    }
  };

  const inspectSinglePgn = async (
    rawPgn: string,
    overrideColor: Color | null,
    gameIdx: number | null = null
  ) => {
    setLoading(true);
    setError(null);
    setSelectedGameIdx(gameIdx);
    setShowBeforeDev(false);
    try {
      const res = await api.checkGamePgn(rawPgn, overrideColor, false);
      setResult(res);
      if (res.deviation) {
        setCurrentIdx(res.deviation.ply - 1);
      } else {
        setCurrentIdx(res.moves.length - 1);
      }
      await enrichDeviation(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to check PGN");
    } finally {
      setLoading(false);
    }
  };

  const runLichessSync = async () => {
    setBatchLoading(true);
    setError(null);
    setResult(null);
    setSelectedGameIdx(null);
    try {
      const perf_types =
        perfPreset === "with_blitz" ? ["rapid", "classical", "blitz"] : ["rapid", "classical"];
      const res = await api.checkLichessGames({
        username: username.trim() || undefined,
        max_games: maxGames,
        perf_types,
      });
      setBatchResult(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to fetch Lichess games");
    } finally {
      setBatchLoading(false);
    }
  };

  const runStudySync = async () => {
    if (!otbStudyInput.trim()) return;
    setBatchLoading(true);
    setError(null);
    setResult(null);
    setSelectedGameIdx(null);
    try {
      const res = await api.checkStudyGames({
        study_id_or_url: otbStudyInput.trim(),
        color_override: studyColor === "auto" ? null : studyColor,
        save_default: true,
      });
      setBatchResult(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to check OTB study");
    } finally {
      setBatchLoading(false);
    }
  };

  const activeMove =
    result && currentIdx >= 0 && result.moves[currentIdx] ? result.moves[currentIdx] : null;

  const isViewingDeviation = Boolean(
    result?.deviation && activeMove && activeMove.ply === result.deviation.ply
  );

  const displayFen = useMemo(() => {
    if (!result) return START_FULL_FEN;
    if (isViewingDeviation && showBeforeDev && result.deviation) {
      return result.deviation.full_from_fen;
    }
    if (!activeMove) return result.full_start_fen;
    return activeMove.full_to_fen;
  }, [result, activeMove, isViewingDeviation, showBeforeDev]);

  const displayLastMove: [string, string] | null = useMemo(() => {
    if (!activeMove || (isViewingDeviation && showBeforeDev)) return null;
    return [activeMove.uci.slice(0, 2), activeMove.uci.slice(2, 4)];
  }, [activeMove, isViewingDeviation, showBeforeDev]);

  const shapes: ArrowShape[] = useMemo(() => {
    if (!result?.deviation || !isViewingDeviation) return [];
    const arr: ArrowShape[] = [];
    for (const exp of result.deviation.expected_moves) {
      arr.push({
        orig: exp.move_uci.slice(0, 2),
        dest: exp.move_uci.slice(2, 4),
        brush: "green",
      });
      for (const arrow of exp.arrows || []) {
        if (!arr.some((item) => item.orig === arrow.orig && item.dest === arrow.dest && item.brush === arrow.brush)) {
          arr.push(arrow);
        }
      }
    }
    if (showBeforeDev) {
      arr.push({
        orig: result.deviation.played_uci.slice(0, 2),
        dest: result.deviation.played_uci.slice(2, 4),
        brush: "red",
      });
    }
    if (result.deviation.best_move_uci) {
      arr.push({
        orig: result.deviation.best_move_uci.slice(0, 2),
        dest: result.deviation.best_move_uci.slice(2, 4),
        brush: "blue",
      });
    }
    return arr;
  }, [result, isViewingDeviation, showBeforeDev]);

  const openBatchGame = (g: BatchGameSummary) => {
    void inspectSinglePgn(g.pgn, g.color, g.index);
  };

  return (
    <div className="max-w-6xl mx-auto px-2 sm:px-4 pt-2 pb-24 md:py-5 space-y-4">
      {/* Top Source Selector & Input Card */}
      <div className="p-4 rounded-xl bg-[#161d26] border border-slate-800 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-slate-100">
              Game Analysis
            </h2>
            <p className="text-xs text-slate-400">
              Check recent Lichess games, an OTB tournament study, or a single PGN against your
              repertoire.
            </p>
          </div>

          <div className="inline-flex rounded-lg bg-slate-900 border border-slate-800 p-0.5">
            {[
              { id: "lichess" as const, label: "Lichess Games", icon: CloudDownload },
              { id: "study" as const, label: "OTB Study", icon: BookOpen },
              { id: "pgn" as const, label: "Paste PGN", icon: FileSearch },
            ].map((t) => {
              const Icon = t.icon;
              return (
                <button
                  key={t.id}
                  onClick={() => {
                    setMode(t.id);
                    setError(null);
                  }}
                  className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-semibold transition ${
                    mode === t.id
                      ? "bg-emerald-500/20 text-emerald-300"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span>{t.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Mode 1: Recent Lichess Games */}
        {mode === "lichess" && (
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="Lichess username"
              className="w-36 bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-2 text-xs text-slate-100"
            />
            <select
              value={maxGames}
              onChange={(e) => setMaxGames(Number(e.target.value))}
              className="bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-2 text-xs text-slate-200"
            >
              <option value={10}>Last 10 games</option>
              <option value={20}>Last 20 games</option>
              <option value={30}>Last 30 games</option>
            </select>
            <select
              value={perfPreset}
              onChange={(e) =>
                setPerfPreset(e.target.value as "rapid_classical" | "with_blitz")
              }
              className="bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-2 text-xs text-slate-200"
            >
              <option value="rapid_classical">Rapid + Classical</option>
              <option value="with_blitz">Rapid + Classical + Blitz</option>
            </select>
            <button
              onClick={() => void runLichessSync()}
              disabled={batchLoading}
              className="ml-auto flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-xs transition disabled:opacity-50"
            >
              <CloudDownload className="w-4 h-4" />
              {batchLoading ? "Fetching..." : "Pull & Check Games"}
            </button>
          </div>
        )}

        {/* Mode 2: OTB Study */}
        {mode === "study" && (
          <div className="space-y-2">
            <div className="flex flex-col sm:flex-row gap-2">
              <input
                type="text"
                value={otbStudyInput}
                onChange={(e) => setOtbStudyInput(e.target.value)}
                placeholder="Lichess study URL or ID (e.g. an OTB tournament study)"
                className="flex-1 bg-slate-900 border border-slate-700 rounded-lg px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500"
              />
              <select
                value={studyColor}
                onChange={(e) => setStudyColor(e.target.value as "auto" | Color)}
                className="bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-2 text-xs text-slate-200"
              >
                <option value="auto">Auto color (header / orientation)</option>
                <option value="white">Force White</option>
                <option value="black">Force Black</option>
              </select>
              <button
                onClick={() => void runStudySync()}
                disabled={batchLoading || !otbStudyInput.trim()}
                className="flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-xs transition disabled:opacity-50"
              >
                <BookOpen className="w-4 h-4" />
                {batchLoading ? "Checking..." : "Check Study Games"}
              </button>
            </div>
            <p className="text-[11px] text-slate-400">
              Tip: Put each OTB game as a chapter in a separate Lichess study (with your orientation
              or name in White/Black). It won&apos;t be mixed into your repertoire studies, and the
              study ID is remembered automatically.
            </p>
          </div>
        )}

        {/* Mode 3: Paste PGN */}
        {mode === "pgn" && (
          <div className="space-y-2.5">
            <textarea
              value={pgn}
              onChange={(e) => setPgn(e.target.value)}
              rows={4}
              placeholder={`Paste PGN here, e.g.:\n[White "Opponent"]\n[Black "You"]\n1. e4 e6 2. d4 d5 3. e5 Bd7 4. c3 ...`}
              className="w-full rounded-lg bg-slate-900 border border-slate-700 p-2.5 text-xs font-mono text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-emerald-500"
            />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-3 flex-wrap">
                <div className="inline-flex rounded-lg bg-slate-900 border border-slate-800 p-0.5">
                  {(["auto", "white", "black"] as const).map((c) => (
                    <button
                      key={c}
                      onClick={() => setColorChoice(c)}
                      className={`px-2.5 py-1 rounded-md text-xs font-semibold capitalize transition ${
                        colorChoice === c
                          ? "bg-emerald-500/20 text-emerald-300"
                          : "text-slate-400 hover:text-slate-200"
                      }`}
                    >
                      {c === "auto" ? "Auto" : c}
                    </button>
                  ))}
                </div>
                <label className="flex items-center gap-2 text-xs text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={evaluateDev}
                    onChange={(e) => setEvaluateDev(e.target.checked)}
                    className="rounded accent-emerald-500"
                  />
                  <span>Evaluate deviation</span>
                </label>
              </div>
              <button
                onClick={() =>
                  void inspectSinglePgn(pgn, colorChoice === "auto" ? null : colorChoice, null)
                }
                disabled={loading || !pgn.trim()}
                className="flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-xs transition disabled:opacity-50"
              >
                <FileSearch className="w-4 h-4" />
                {loading ? "Checking..." : "Check PGN"}
              </button>
            </div>
          </div>
        )}

        {error && (
          <div className="p-2.5 rounded-lg bg-rose-500/10 border border-rose-500/30 text-xs text-rose-300">
            {error}
          </div>
        )}
      </div>

      {/* Batch Deviation Digest (Lichess Games or OTB Study) */}
      {batchResult && mode !== "pgn" && (
        <div className="p-4 rounded-xl bg-[#161d26] border border-slate-800 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-slate-100">
                Deviation Digest · {batchResult.source_label}
              </h3>
              <p className="text-xs text-slate-400">
                {batchResult.total_games} games checked — tap any game to inspect &amp; evaluate
                the deviation on the board below.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-semibold">
              <span className="px-2 py-0.5 rounded-full bg-rose-500/15 text-rose-300 border border-rose-500/30">
                You deviated: {batchResult.user_deviations}
              </span>
              <span className="px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/30">
                Opp deviated: {batchResult.opponent_deviations}
              </span>
              <span className="px-2 py-0.5 rounded-full bg-sky-500/15 text-sky-300 border border-sky-500/30">
                End of book: {batchResult.end_of_book_games}
              </span>
            </div>
          </div>

          {/* Recurring deviations highlights */}
          {(batchResult.top_opponent_deviations.length > 0 ||
            batchResult.top_user_deviations.length > 0) && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {batchResult.top_opponent_deviations.length > 0 && (
                <div className="p-3 rounded-lg bg-slate-900/70 border border-slate-800 space-y-1.5">
                  <div className="text-[11px] font-semibold uppercase tracking-wide text-amber-300">
                    Top Uncovered Opponent Moves Faced
                  </div>
                  <div className="space-y-1">
                    {batchResult.top_opponent_deviations.slice(0, 5).map((d, i) => (
                      <div
                        key={i}
                        className="flex items-center justify-between gap-2 text-xs"
                      >
                        <span className="font-mono text-slate-200 truncate">
                          <strong className="text-amber-300">{d.count}×</strong> {d.line_san}
                        </span>
                        <a
                          href={d.chapter_url || d.lichess_url}
                          target="_blank"
                          rel="noreferrer"
                          className="text-sky-400 hover:underline shrink-0 inline-flex items-center gap-0.5 text-[11px]"
                        >
                          Lichess <ExternalLink className="w-3 h-3" />
                        </a>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {batchResult.top_user_deviations.length > 0 && (
                <div className="p-3 rounded-lg bg-slate-900/70 border border-slate-800 space-y-1.5">
                  <div className="text-[11px] font-semibold uppercase tracking-wide text-rose-300">
                    Book Moves You Missed in Real Games
                  </div>
                  <div className="space-y-1">
                    {batchResult.top_user_deviations.slice(0, 5).map((d, i) => (
                      <div
                        key={i}
                        className="flex items-center justify-between gap-2 text-xs"
                      >
                        <span className="font-mono text-slate-200 truncate">
                          <strong className="text-rose-300">{d.count}×</strong> {d.line_san}{" "}
                          <span className="text-emerald-300">
                            (book: {d.expected_sans.join("/")})
                          </span>
                        </span>
                        <a
                          href={d.chapter_url || d.lichess_url}
                          target="_blank"
                          rel="noreferrer"
                          className="text-sky-400 hover:underline shrink-0 inline-flex items-center gap-0.5 text-[11px]"
                        >
                          Study <ExternalLink className="w-3 h-3" />
                        </a>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Clickable Games List */}
          <div className="max-h-64 overflow-y-auto divide-y divide-slate-800/70 rounded-lg border border-slate-800">
            {batchResult.games.map((g) => {
              const isSel = selectedGameIdx === g.index;
              const dev = g.deviation;
              return (
                <button
                  key={g.index}
                  onClick={() => openBatchGame(g)}
                  className={`w-full px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs text-left transition ${
                    isSel
                      ? "bg-emerald-500/15 text-slate-100"
                      : "bg-slate-900/40 hover:bg-slate-800/70 text-slate-300"
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="text-[11px] shrink-0">
                        {g.color === "white" ? "♔" : "♚"}
                      </span>
                      <span className="font-semibold text-slate-100 truncate">
                        {g.chapter_name || `${g.white} vs ${g.black}`}
                      </span>
                      <span className="text-[11px] font-mono text-slate-400 shrink-0">
                        {g.result}
                      </span>
                      {g.date && (
                        <span className="text-[10px] text-slate-500 shrink-0">{g.date}</span>
                      )}
                    </div>
                    {dev && (
                      <div className="font-mono text-[11px] text-slate-400 truncate mt-0.5">
                        {dev.line_san}
                      </div>
                    )}
                  </div>

                  <div className="shrink-0">
                    {!dev ? (
                      <span className="px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 text-[10px] font-semibold">
                        All in book
                      </span>
                    ) : dev.deviated_by === "user" ? (
                      <span className="px-2 py-0.5 rounded bg-rose-500/20 text-rose-300 text-[10px] font-semibold">
                        You: {dev.move_number}.{dev.ply % 2 === 0 ? ".." : ""} {dev.played_san} (book{" "}
                        {dev.expected_sans[0] || "?"})
                      </span>
                    ) : dev.deviated_by === "opponent" ? (
                      <span className="px-2 py-0.5 rounded bg-amber-500/20 text-amber-300 text-[10px] font-semibold">
                        Opp: {dev.move_number}.{dev.ply % 2 === 0 ? ".." : ""} {dev.played_san}
                      </span>
                    ) : (
                      <span className="px-2 py-0.5 rounded bg-sky-500/15 text-sky-300 text-[10px] font-semibold">
                        End of book (move {dev.move_number})
                      </span>
                    )}
                  </div>
                </button>
              );
            })}
            {batchResult.games.length === 0 && (
              <div className="p-4 text-center text-xs text-slate-400">
                No games found matching that filter.
              </div>
            )}
          </div>
        </div>
      )}

      {(loading || evalLoading) && (
        <div className="p-3 rounded-xl bg-[#161d26] border border-sky-500/30 text-xs text-sky-300 animate-pulse">
          {loading
            ? "Checking the game against your repertoire…"
            : "Evaluating the deviation…"}
        </div>
      )}

      {/* Interactive Single-Game Deviation Viewer */}
      {result && (
        <div className="grid grid-cols-1 md:grid-cols-[minmax(0,400px)_minmax(0,1fr)] lg:grid-cols-[minmax(0,480px)_minmax(0,1fr)] gap-3 sm:gap-4 items-start">
          {/* Board + Stepper */}
          <div className="min-w-0 w-full space-y-2.5">
            <ChessBoard
              fen={displayFen}
              orientation={result.color}
              interactive={false}
              lastMove={displayLastMove}
              shapes={shapes}
            />

            <div className="board-frame flex items-center justify-between gap-1.5">
              <div className="flex items-center gap-1">
                <button
                  onClick={() => setCurrentIdx(-1)}
                  className="p-2 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200"
                  title="Start"
                >
                  <SkipBack className="w-4 h-4" />
                </button>
                <button
                  onClick={() => setCurrentIdx((i) => Math.max(-1, i - 1))}
                  disabled={currentIdx < 0}
                  className="p-2 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 disabled:opacity-40"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <button
                  onClick={() =>
                    setCurrentIdx((i) => Math.min(result.moves.length - 1, i + 1))
                  }
                  disabled={currentIdx >= result.moves.length - 1}
                  className="p-2 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-200 disabled:opacity-40"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>

              {result.deviation && (
                <button
                  onClick={() => {
                    setCurrentIdx(result.deviation!.ply - 1);
                    setShowBeforeDev((v) => (isViewingDeviation ? !v : true));
                  }}
                  className="flex items-center gap-1 px-2.5 py-2 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-xs font-semibold text-amber-300"
                >
                  <Target className="w-3.5 h-3.5" />
                  {isViewingDeviation
                    ? showBeforeDev
                      ? "Show After Deviation"
                      : "Compare Before Move"
                    : "Jump to Deviation"}
                </button>
              )}
            </div>
          </div>

          {/* Deviation Summary + Move List */}
          <div className="min-w-0 w-full space-y-3">
            <div className="p-3 rounded-xl bg-[#161d26] border border-slate-800 flex items-center justify-between text-xs">
              <div>
                <div className="font-semibold text-slate-100">
                  {result.headers.white} vs {result.headers.black}
                </div>
                <div className="text-slate-400">
                  Checked as{" "}
                  <strong className="capitalize text-emerald-300">{result.color}</strong> ·{" "}
                  {result.book_plies} of {result.total_plies} half-moves in book
                </div>
              </div>
              <span className="font-mono text-slate-300">{result.headers.result}</span>
            </div>

            {result.deviation ? (
              <div
                className={`p-4 rounded-xl border space-y-2.5 ${
                  result.deviation.deviated_by === "user"
                    ? "bg-rose-500/10 border-rose-500/30"
                    : result.deviation.deviated_by === "opponent"
                    ? "bg-amber-500/10 border-amber-500/30"
                    : "bg-sky-500/10 border-sky-500/30"
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <AlertTriangle
                      className={`w-4 h-4 shrink-0 ${
                        result.deviation.deviated_by === "user"
                          ? "text-rose-400"
                          : result.deviation.deviated_by === "opponent"
                          ? "text-amber-400"
                          : "text-sky-400"
                      }`}
                    />
                    <h3 className="text-sm font-semibold text-slate-100">
                      {result.deviation.deviated_by === "user"
                        ? `You deviated on move ${result.deviation.move_number} (${result.deviation.played_san})`
                        : result.deviation.deviated_by === "opponent"
                        ? `Opponent deviated on move ${result.deviation.move_number} (${result.deviation.played_san})`
                        : `Reached end of your book on move ${result.deviation.move_number} (${result.deviation.played_san})`}
                    </h3>
                  </div>
                  <a
                    href={
                      result.deviation.expected_moves[0]?.sources[0]?.chapter_url ||
                      result.deviation.lichess_url
                    }
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-xs text-sky-300 shrink-0 hover:underline"
                  >
                    Lichess <ExternalLink className="w-3 h-3" />
                  </a>
                </div>

                {result.deviation.expected_moves.length > 0 && (
                  <div className="p-2.5 rounded-lg bg-slate-900/75 border border-slate-700/70 text-xs space-y-1">
                    <div>
                      <span className="text-slate-400">Your repertoire had: </span>
                      <strong className="text-emerald-300 font-mono">
                        {result.deviation.expected_moves.map((m) => m.move_san).join(", ")}
                      </strong>
                    </div>
                    {result.deviation.expected_moves[0].comments.length > 0 && (
                      <div className="text-slate-300 leading-relaxed">
                        Note: {result.deviation.expected_moves[0].comments.join(" ")}
                      </div>
                    )}
                  </div>
                )}

                {result.deviation.eval_before && (
                  <div className="flex flex-wrap gap-3 text-xs text-slate-300 tabular-nums">
                    <span>
                      Played ({result.deviation.played_san}):{" "}
                      <strong>
                        {result.deviation.eval_before} → {result.deviation.eval_after_played}
                      </strong>
                      {result.deviation.played_cpl !== null &&
                        result.deviation.played_cpl >= 30 && (
                          <span className="text-rose-300 ml-1">
                            (-{result.deviation.played_cpl} cp)
                          </span>
                        )}
                    </span>
                    {result.deviation.best_move_san && (
                      <span>
                        Engine best:{" "}
                        <strong className="text-sky-300">
                          {result.deviation.best_move_san}
                        </strong>
                      </span>
                    )}
                  </div>
                )}
              </div>
            ) : (
              <div className="p-4 rounded-xl bg-emerald-500/10 border border-emerald-500/30 flex items-center gap-2 text-sm text-emerald-300">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                This game stayed entirely in your repertoire.
              </div>
            )}

            {activeMove && activeMove.comments.length > 0 && (
              <div className="p-3 rounded-xl bg-[#161d26] border border-emerald-500/30 text-xs text-emerald-200">
                <span className="font-semibold">Study note on {activeMove.san}: </span>
                {activeMove.comments.join(" ")}
              </div>
            )}

            <div className="p-3 rounded-xl bg-[#161d26] border border-slate-800">
              <div className="text-[11px] text-slate-400 mb-2">
                Game Moves (emerald = in book, amber/red = first deviation)
              </div>
              <div className="flex flex-wrap gap-1 max-h-60 overflow-y-auto">
                {result.moves.map((m, idx) => {
                  const selected = idx === currentIdx;
                  return (
                    <button
                      key={m.ply}
                      onClick={() => {
                        setCurrentIdx(idx);
                        setShowBeforeDev(false);
                      }}
                      className={`px-2 py-1 rounded text-xs font-mono transition ${
                        selected
                          ? "ring-2 ring-emerald-400 bg-slate-700 text-white font-bold"
                          : m.is_deviation
                          ? "bg-amber-500/25 text-amber-200 font-semibold border border-amber-500/40"
                          : m.in_book
                          ? "bg-emerald-500/15 text-emerald-300 hover:bg-emerald-500/25"
                          : "bg-slate-900 text-slate-400 hover:bg-slate-800"
                      }`}
                    >
                      {m.mover_color === "white" ? `${m.move_number}. ` : ""}
                      {m.san}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
