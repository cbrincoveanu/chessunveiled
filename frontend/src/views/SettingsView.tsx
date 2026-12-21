import { useEffect, useMemo, useState } from "react";
import {
  BookOpen,
  CheckCircle2,
  Database,
  Download,
  ExternalLink,
  Plus,
  RefreshCw,
  Save,
  Trash2,
  XCircle,
} from "lucide-react";
import { api } from "../api";
import type {
  CacheStats,
  Color,
  ExampleStudy,
  ImportableStudy,
  RepertoireSummary,
  SettingsData,
  StudyInfo,
} from "../types";

interface SettingsViewProps {
  studies: StudyInfo[];
  summary: RepertoireSummary | null;
  settings: SettingsData | null;
  onRefreshAll: () => Promise<void>;
  onReviewConflicts: (color: Color) => void;
}

const ALL_SPEEDS = ["ultraBullet", "bullet", "blitz", "rapid", "classical", "correspondence"];
const ALL_RATINGS = [1000, 1200, 1400, 1600, 1800, 2000, 2200, 2500];

export function SettingsView({
  studies,
  summary,
  settings,
  onRefreshAll,
  onReviewConflicts,
}: SettingsViewProps) {
  const [newStudyInput, setNewStudyInput] = useState("");
  const [newColorOverride, setNewColorOverride] = useState<"" | Color>("");
  const [syncing, setSyncing] = useState(false);
  const [adding, setAdding] = useState(false);
  const [saving, setSaving] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [form, setForm] = useState<SettingsData | null>(settings);
  const [cache, setCache] = useState<CacheStats | null>(null);
  const [connectedAs, setConnectedAs] = useState("");
  const [importOpen, setImportOpen] = useState(false);
  const [importable, setImportable] = useState<ImportableStudy[]>([]);
  const [selectedImports, setSelectedImports] = useState<Record<string, boolean>>({});
  const [importLoading, setImportLoading] = useState(false);
  const [importProgress, setImportProgress] = useState<string | null>(null);
  const [examples, setExamples] = useState<ExampleStudy[]>([]);
  const [importingExamples, setImportingExamples] = useState(false);

  useEffect(() => {
    if (settings) setForm(settings);
  }, [settings]);

  const loadMeta = async () => {
    try {
      const res = await api.getSettings();
      setForm(res.settings);
      setCache(res.cache);
      setConnectedAs(res.user.lichess_username);
    } catch {
      // ignore
    }
  };

  const loadExamples = async () => {
    try {
      const res = await api.exampleStudies();
      setExamples(res.studies);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    void loadMeta();
    void loadExamples();
  }, []);

  const selectedCount = useMemo(
    () => Object.values(selectedImports).filter(Boolean).length,
    [selectedImports]
  );

  const exampleCount = useMemo(() => {
    if (examples.length > 0) return examples.length;
    return 3;
  }, [examples]);

  const allExamplesImported = useMemo(() => {
    if (examples.length === 0) return false;
    const studyIds = new Set(studies.map((study) => study.study_id));
    return examples.every((example) => studyIds.has(example.study_id));
  }, [examples, studies]);

  const importExamples = async () => {
    setImportingExamples(true);
    setError(null);
    setStatusMsg(null);
    try {
      const res = await api.importExampleStudies();
      setExamples(res.examples);
      if (res.errors.length > 0) {
        setError(res.errors.map((e) => `${e.study_id}: ${e.error}`).join("; "));
      } else if (res.imported.length > 0) {
        setStatusMsg(
          `Imported ${res.imported.length} example stud${res.imported.length === 1 ? "y" : "ies"} with annotations.`
        );
      } else {
        setStatusMsg("Example repertoire was already synced.");
      }
      await onRefreshAll();
      await loadMeta();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not import example studies");
    } finally {
      setImportingExamples(false);
    }
  };

  const handleAddStudy = async () => {
    if (!newStudyInput.trim()) return;
    setAdding(true);
    setError(null);
    setStatusMsg(null);
    try {
      const res = await api.addStudy(
        newStudyInput.trim(),
        newColorOverride === "" ? null : newColorOverride,
        true
      );
      setNewStudyInput("");
      setNewColorOverride("");
      if (res.sync?.errors?.length) {
        setError(res.sync.errors.map((e) => `${e.study_id}: ${e.error}`).join("; "));
      } else {
        setStatusMsg("Study added and synced.");
      }
      await onRefreshAll();
      await loadMeta();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to add study");
    } finally {
      setAdding(false);
    }
  };

  const openImportPicker = async () => {
    setImportOpen(true);
    setError(null);
    setImportLoading(true);
    try {
      const res = await api.importableStudies();
      setImportable(res.studies);
      setSelectedImports(
        Object.fromEntries(
          res.studies
            .filter((study) => !study.already_imported)
            .map((study) => [study.study_id, true])
        )
      );
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Could not list your Lichess studies. Reconnect your account."
      );
    } finally {
      setImportLoading(false);
    }
  };

  const importSelected = async () => {
    const targets = importable.filter(
      (study) => selectedImports[study.study_id] && !study.already_imported
    );
    if (targets.length === 0) return;
    setImportLoading(true);
    setError(null);
    try {
      for (let index = 0; index < targets.length; index += 1) {
        setImportProgress(`Importing ${index + 1}/${targets.length}: ${targets[index].name}`);
        await api.addStudy(targets[index].study_id, null, true);
      }
      setImportProgress(null);
      setStatusMsg(`Imported ${targets.length} studies from Lichess.`);
      setImportOpen(false);
      await onRefreshAll();
      await loadMeta();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Import failed");
    } finally {
      setImportLoading(false);
      setImportProgress(null);
    }
  };

  const handleSyncAll = async (studyId?: string) => {
    setSyncing(true);
    setError(null);
    setStatusMsg(null);
    try {
      const res = await api.syncStudies(studyId);
      if (res.errors.length > 0) {
        setError(res.errors.map((e) => `${e.study_id}: ${e.error}`).join("; "));
      } else {
        setStatusMsg(
          `Synced ${res.synced.length} stud${res.synced.length === 1 ? "y" : "ies"} cleanly.`
        );
      }
      await onRefreshAll();
      await loadMeta();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Sync failed");
    } finally {
      setSyncing(false);
    }
  };

  const handleDelete = async (studyId: string) => {
    setError(null);
    try {
      await api.deleteStudy(studyId);
      await onRefreshAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Delete failed");
    }
  };

  const handleToggle = async (study: StudyInfo) => {
    try {
      await api.patchStudy(study.study_id, { enabled: !study.enabled });
      await onRefreshAll();
    } catch {
      // ignore
    }
  };

  const handleSaveSettings = async () => {
    if (!form) return;
    setSaving(true);
    setError(null);
    setStatusMsg(null);
    try {
      // Send only fields edited by this form so puzzle_rating, puzzle_angle,
      // and otb_study_id are never overwritten with stale values.
      await api.updateSettings({
        explorer_speeds: form.explorer_speeds,
        explorer_ratings: form.explorer_ratings,
        browser_engine_seconds: form.browser_engine_seconds,
        sparring_elo: form.sparring_elo,
        out_of_book_moves: form.out_of_book_moves,
        gap_max_ply: form.gap_max_ply,
        gap_min_reach: form.gap_min_reach,
        lichess_username: form.lichess_username,
      });
      setStatusMsg("Settings saved.");
      await onRefreshAll();
      await loadMeta();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save settings");
    } finally {
      setSaving(false);
    }
  };

  const toggleSpeed = (speed: string) => {
    if (!form) return;
    const exists = form.explorer_speeds.includes(speed);
    const next = exists
      ? form.explorer_speeds.filter((item) => item !== speed)
      : [...form.explorer_speeds, speed];
    if (next.length > 0) setForm({ ...form, explorer_speeds: next });
  };

  const toggleRating = (rating: number) => {
    if (!form) return;
    const exists = form.explorer_ratings.includes(rating);
    const next = exists
      ? form.explorer_ratings.filter((item) => item !== rating)
      : [...form.explorer_ratings, rating].sort((a, b) => a - b);
    if (next.length > 0) setForm({ ...form, explorer_ratings: next });
  };

  return (
    <div className="space-y-3">
      {statusMsg && (
        <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-xs text-emerald-300 flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          {statusMsg}
        </div>
      )}
      {error && (
        <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-300 flex items-center gap-2">
          <XCircle className="w-4 h-4 shrink-0" />
          {error}
        </div>
      )}

      <section className="p-3.5 rounded-xl bg-[#161d26] border border-slate-800 space-y-3">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div>
            <h2 className="text-sm font-semibold text-slate-100">Lichess Studies</h2>
            <p className="text-[11px] text-slate-400">
              Sync public, unlisted, or private Lichess studies.
            </p>
          </div>
          <button
            onClick={() => void handleSyncAll()}
            disabled={syncing}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-xs disabled:opacity-60"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${syncing ? "animate-spin" : ""}`} />
            {syncing ? "Syncing…" : "Sync all"}
          </button>
        </div>

        {summary && (
          <div className="grid grid-cols-2 gap-2 text-[11px]">
            {(["white", "black"] as const).map((color) => (
              <div
                key={color}
                className="p-2 rounded-lg bg-slate-900/70 border border-slate-800 flex items-center justify-between gap-1"
              >
                <span className="font-semibold text-slate-200">
                  {color === "white" ? "♔ White" : "♚ Black"}
                </span>
                <span className="text-slate-400 tabular-nums text-right">
                  {summary[color].chapters} ch · {summary[color].user_positions} moves
                  {summary[color].conflicts > 0 && (
                    <>
                      {" · "}
                      <button
                        onClick={() => onReviewConflicts(color)}
                        title={`Show the conflicting lines in the ${color} repertoire`}
                        className="text-rose-400 hover:text-rose-200 underline underline-offset-2"
                      >
                        {summary[color].conflicts} conflict
                        {summary[color].conflicts === 1 ? "" : "s"} · review
                      </button>
                    </>
                  )}
                </span>
              </div>
            ))}
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <button
            onClick={() => void openImportPicker()}
            className="w-full flex items-center justify-center gap-2 py-2 rounded-lg bg-sky-500/15 hover:bg-sky-500/25 border border-sky-500/40 text-sky-300 font-semibold text-xs"
          >
            <Download className="w-3.5 h-3.5" />
            Import from my Lichess Studies
          </button>
          <button
            onClick={() => void importExamples()}
            disabled={importingExamples || allExamplesImported}
            className="w-full flex items-center justify-center gap-2 py-2 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/40 text-emerald-300 font-semibold text-xs disabled:opacity-60"
          >
            {allExamplesImported ? (
              <CheckCircle2 className="w-3.5 h-3.5" />
            ) : (
              <BookOpen className="w-3.5 h-3.5" />
            )}
            {importingExamples
              ? "Importing examples…"
              : allExamplesImported
              ? "Starter repertoire added"
              : "Import starter repertoire"}
          </button>
        </div>
        <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-slate-500">
          <span>Starter repertoire:</span>
          {(examples.length > 0
            ? examples.map((example) => ({ id: example.study_id, label: example.label }))
            : [
                { id: "white-e4", label: "White vs 1. e4" },
                { id: "black-e4", label: "Black vs 1. e4" },
                { id: "black-d4", label: "Black vs 1. d4" },
              ]
          ).map((example) => (
            <span
              key={example.id}
              className="px-1.5 py-0.5 rounded bg-slate-900 border border-slate-800 text-slate-400"
            >
              {example.label}
            </span>
          ))}
          <span>· {exampleCount} annotated studies</span>
        </div>

        {importOpen && (
          <div className="p-3 rounded-lg bg-slate-900/80 border border-slate-700 space-y-2.5">
            <div className="flex items-center justify-between">
              <div className="text-xs font-semibold text-slate-200">Choose studies to import</div>
              <button
                onClick={() => setImportOpen(false)}
                className="text-[11px] text-slate-400 hover:text-slate-200"
              >
                Close
              </button>
            </div>
            {importLoading && (
              <div className="text-[11px] text-sky-300 animate-pulse">
                {importProgress ?? "Loading your Lichess study list…"}
              </div>
            )}
            {!importLoading && importable.length === 0 && (
              <p className="text-[11px] text-slate-500">
                No studies returned. You can still paste a public study URL below.
              </p>
            )}
            <div className="space-y-1.5 max-h-48 overflow-y-auto">
              {importable.map((study) => (
                <label
                  key={study.study_id}
                  className={`flex items-center gap-2 p-2 rounded-lg border text-xs ${
                    study.already_imported
                      ? "opacity-50 border-slate-800 bg-slate-900"
                      : "border-slate-700 bg-slate-900/70 hover:bg-slate-800/70"
                  }`}
                >
                  <input
                    type="checkbox"
                    disabled={study.already_imported}
                    checked={Boolean(selectedImports[study.study_id])}
                    onChange={(event) =>
                      setSelectedImports((current) => ({
                        ...current,
                        [study.study_id]: event.target.checked,
                      }))
                    }
                    className="rounded accent-emerald-500"
                  />
                  <span className="flex-1 min-w-0 truncate text-slate-200">{study.name}</span>
                  <span className="text-[10px] font-mono text-slate-500">
                    {study.study_id}
                  </span>
                  {study.already_imported && (
                    <span className="text-[10px] text-emerald-400">Synced</span>
                  )}
                </label>
              ))}
            </div>
            <button
              onClick={() => void importSelected()}
              disabled={importLoading || selectedCount === 0}
              className="w-full flex items-center justify-center gap-1.5 py-2 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-xs disabled:opacity-50"
            >
              <Download className="w-3.5 h-3.5" />
              Import selected ({selectedCount})
            </button>
          </div>
        )}

        <div className="flex flex-col sm:flex-row gap-2">
          <input
            type="text"
            value={newStudyInput}
            onChange={(event) => setNewStudyInput(event.target.value)}
            placeholder="https://lichess.org/study/abcdefgh or 8-char ID"
            className="flex-1 bg-slate-900 border border-slate-700 rounded-lg px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500"
          />
          <select
            value={newColorOverride}
            onChange={(event) => setNewColorOverride(event.target.value as "" | Color)}
            className="bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-2 text-xs text-slate-200"
          >
            <option value="">Auto orientation</option>
            <option value="white">Force White</option>
            <option value="black">Force Black</option>
          </select>
          <button
            onClick={() => void handleAddStudy()}
            disabled={adding || !newStudyInput.trim()}
            className="flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg bg-sky-500/20 hover:bg-sky-500/30 border border-sky-500/40 text-sky-300 font-semibold text-xs disabled:opacity-50"
          >
            <Plus className="w-3.5 h-3.5" />
            {adding ? "Adding…" : "Add & sync"}
          </button>
        </div>

        <div className="space-y-2">
          {studies.length === 0 && (
            <div className="p-3 rounded-lg bg-slate-900/60 border border-dashed border-slate-700 text-center">
              <p className="text-xs text-slate-300 font-medium">Your repertoire is empty.</p>
              <p className="text-[11px] text-slate-500 mt-1">
                Start with the beginner example repertoire, or import your own studies.
              </p>
            </div>
          )}
          {studies.map((study) => (
            <div
              key={study.study_id}
              className="p-2.5 rounded-lg bg-slate-900/70 border border-slate-800 flex items-center justify-between gap-2"
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={study.enabled}
                    onChange={() => void handleToggle(study)}
                    className="rounded accent-emerald-500"
                  />
                  <a
                    href={study.url}
                    target="_blank"
                    rel="noreferrer"
                    className="text-xs font-semibold text-slate-100 hover:text-sky-300 inline-flex items-center gap-1 truncate"
                  >
                    {study.name || study.study_id}
                    <ExternalLink className="w-3 h-3 shrink-0" />
                  </a>
                  <span className="text-[9px] font-mono text-slate-500">{study.study_id}</span>
                </div>
                <div className="text-[10px] text-slate-400 mt-0.5 pl-5">
                  {study.chapter_count} chapters · {study.position_count} positions ·{" "}
                  {study.last_synced_at
                    ? `synced ${new Date(study.last_synced_at).toLocaleDateString()}`
                    : "not synced"}
                </div>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <button
                  onClick={() => void handleSyncAll(study.study_id)}
                  disabled={syncing}
                  className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300"
                  title="Sync this study"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${syncing ? "animate-spin" : ""}`} />
                </button>
                <button
                  onClick={() => void handleDelete(study.study_id)}
                  className="p-1.5 rounded-lg bg-slate-800 hover:bg-rose-500/20 text-slate-400 hover:text-rose-300"
                  title="Remove study"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          ))}
        </div>
      </section>

      {form && (
        <section className="p-3.5 rounded-xl bg-[#161d26] border border-slate-800 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-slate-100">Sparring &amp; engine</h2>
            <button
              onClick={() => void handleSaveSettings()}
              disabled={saving}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-xs"
            >
              <Save className="w-3.5 h-3.5" />
              {saving ? "Saving…" : "Save"}
            </button>
          </div>

          <div>
            <label className="block text-[11px] text-slate-400 mb-1.5">Explorer speeds</label>
            <div className="flex flex-wrap gap-1.5">
              {ALL_SPEEDS.map((speed) => {
                const active = form.explorer_speeds.includes(speed);
                return (
                  <button
                    key={speed}
                    onClick={() => toggleSpeed(speed)}
                    className={`px-2 py-0.5 rounded-lg text-[11px] border transition ${
                      active
                        ? "bg-emerald-500/15 border-emerald-500/40 text-emerald-300 font-semibold"
                        : "bg-slate-900 border-slate-800 text-slate-400"
                    }`}
                  >
                    {speed}
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <label className="block text-[11px] text-slate-400 mb-1.5">Explorer rating buckets</label>
            <div className="flex flex-wrap gap-1.5">
              {ALL_RATINGS.map((rating) => {
                const active = form.explorer_ratings.includes(rating);
                return (
                  <button
                    key={rating}
                    onClick={() => toggleRating(rating)}
                    className={`px-2 py-0.5 rounded-lg text-[11px] border tabular-nums transition ${
                      active
                        ? "bg-sky-500/15 border-sky-500/40 text-sky-300 font-semibold"
                        : "bg-slate-900 border-slate-800 text-slate-400"
                    }`}
                  >
                    {rating}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2 text-[11px]">
            <label className="block text-slate-400 space-y-1">
              <span>Browser engine think time (s)</span>
              <input
                type="number"
                min={0.5}
                max={10}
                step={0.5}
                value={form.browser_engine_seconds}
                onChange={(event) =>
                  setForm({ ...form, browser_engine_seconds: Number(event.target.value) })
                }
                className="w-full bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-1.5 text-slate-100"
              />
            </label>
            <label className="block text-slate-400 space-y-1">
              <span>Sparring Elo</span>
              <input
                type="number"
                min={1320}
                max={3000}
                step={50}
                value={form.sparring_elo}
                onChange={(event) =>
                  setForm({ ...form, sparring_elo: Number(event.target.value) })
                }
                className="w-full bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-1.5 text-slate-100"
              />
            </label>
            <label className="block text-slate-400 space-y-1">
              <span>Out-of-book moves</span>
              <input
                type="number"
                min={0}
                max={15}
                value={form.out_of_book_moves}
                onChange={(event) =>
                  setForm({ ...form, out_of_book_moves: Number(event.target.value) })
                }
                className="w-full bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-1.5 text-slate-100"
              />
            </label>
            <label className="block text-slate-400 space-y-1">
              <span>Gap max ply</span>
              <input
                type="number"
                min={4}
                max={30}
                value={form.gap_max_ply}
                onChange={(event) =>
                  setForm({ ...form, gap_max_ply: Number(event.target.value) })
                }
                className="w-full bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-1.5 text-slate-100"
              />
            </label>
            <label className="block text-slate-400 space-y-1">
              <span>Gap min reach (%)</span>
              <input
                type="number"
                min={0.05}
                max={50}
                step={0.05}
                value={Number((form.gap_min_reach * 100).toFixed(2))}
                onChange={(event) =>
                  setForm({ ...form, gap_min_reach: Number(event.target.value) / 100 })
                }
                className="w-full bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-1.5 text-slate-100"
              />
            </label>
            <label className="block text-slate-400 space-y-1">
              <span>Lichess username</span>
              <input
                type="text"
                value={form.lichess_username}
                onChange={(event) =>
                  setForm({ ...form, lichess_username: event.target.value })
                }
                className="w-full bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-1.5 text-slate-100"
              />
            </label>
          </div>
          <p className="text-[10px] text-slate-500">
            Time Stockfish spends per position in your browser (default 1s). Saved Cloud evals are
            reused automatically; local results at depth 18+ are shared with the cache.
          </p>
        </section>
      )}

      {(cache || connectedAs) && (
        <section className="p-3.5 rounded-xl bg-[#161d26] border border-slate-800 space-y-2.5">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-100">
            <Database className="w-4 h-4 text-sky-400" />
            Account &amp; shared cache
          </div>
          <div className="text-[11px] text-slate-400">
            Connected as{" "}
            <a
              href={`https://lichess.org/@/${encodeURIComponent(connectedAs)}`}
              target="_blank"
              rel="noreferrer"
              className="text-sky-300 hover:underline"
            >
              @{connectedAs}
            </a>
          </div>
          <div className="grid grid-cols-2 gap-2 text-[11px]">
            <div className="p-2 rounded-lg bg-slate-900/70 border border-slate-800">
              <div className="text-slate-500">Explorer cached</div>
              <div className="font-semibold text-slate-100 tabular-nums">
                {cache?.explorer_entries ?? 0} positions
              </div>
            </div>
            <div className="p-2 rounded-lg bg-slate-900/70 border border-slate-800">
              <div className="text-slate-500">Cloud evals</div>
              <div className="font-semibold text-slate-100 tabular-nums">
                {cache?.eval_cloud_entries ?? 0}
              </div>
            </div>
            <div className="p-2 rounded-lg bg-slate-900/70 border border-slate-800">
              <div className="text-slate-500">Browser contributions</div>
              <div className="font-semibold text-slate-100 tabular-nums">
                {cache?.eval_client_entries ?? 0}
              </div>
            </div>
            <div className="p-2 rounded-lg bg-slate-900/70 border border-slate-800">
              <div className="text-slate-500">Your tracked positions</div>
              <div className="font-semibold text-slate-100 tabular-nums">
                {cache?.training_tracked_positions ?? 0}
              </div>
            </div>
            <div className="p-2 rounded-lg bg-slate-900/70 border border-slate-800">
              <div className="text-slate-500">Puzzle pool</div>
              <div className="font-semibold text-slate-100 tabular-nums">
                {cache?.puzzle_entries ?? 0}
              </div>
            </div>
            <div className="p-2 rounded-lg bg-slate-900/70 border border-slate-800">
              <div className="text-slate-500">Your SRS puzzles</div>
              <div className="font-semibold text-slate-100 tabular-nums">
                {cache?.puzzle_enrolled ?? 0}
              </div>
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
