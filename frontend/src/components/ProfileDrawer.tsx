import { useEffect, useState } from "react";
import { AlertTriangle, LogOut, Settings2, Trash2, X } from "lucide-react";
import { api } from "../api";
import type {
  AuthUser,
  Color,
  MetaInfo,
  RepertoireSummary,
  SettingsData,
  StudyInfo,
} from "../types";
import { SettingsView } from "../views/SettingsView";

interface ProfileDrawerProps {
  user: AuthUser;
  studies: StudyInfo[];
  summary: RepertoireSummary | null;
  settings: SettingsData | null;
  meta: MetaInfo | null;
  onClose: () => void;
  onRefreshAll: () => Promise<void>;
  onSignedOut: () => void;
  onReviewConflicts: (color: Color) => void;
  onPrivacy: () => void;
}

export function ProfileDrawer({
  user,
  studies,
  summary,
  settings,
  meta,
  onClose,
  onRefreshAll,
  onSignedOut,
  onReviewConflicts,
  onPrivacy,
}: ProfileDrawerProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const logout = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.logout();
      onSignedOut();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Sign out failed");
    } finally {
      setBusy(false);
    }
  };

  const deleteAccount = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.deleteAccount();
      onSignedOut();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Account deletion failed");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[60] flex justify-end">
      <div className="absolute inset-0 bg-black/55 backdrop-blur-[2px]" onClick={onClose} />
      <aside
        className="relative w-full sm:max-w-[540px] h-full bg-[#0f1419] border-l border-slate-800 shadow-2xl flex flex-col"
        role="dialog"
        aria-modal="true"
        aria-label="Account, settings, and data"
      >
        <div className="shrink-0 px-4 py-3 border-b border-slate-800 flex items-center justify-between bg-[#111820]">
          <div className="flex items-center gap-2">
            <span className="w-8 h-8 rounded-full bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-300 font-semibold">
              {user.lichess_username.slice(0, 1).toUpperCase()}
            </span>
            <div>
              <div className="text-sm font-semibold text-slate-100">
                {user.lichess_username}
              </div>
              <a
                href={`https://lichess.org/@/${encodeURIComponent(user.lichess_username)}`}
                target="_blank"
                rel="noreferrer"
                className="text-[10px] text-sky-400 hover:underline"
              >
                lichess.org/@{user.lichess_username}
              </a>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300"
            aria-label="Close account drawer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-3 space-y-3">
          <div className="flex items-center gap-2 text-[11px] uppercase tracking-wider text-slate-500 px-1">
            <Settings2 className="w-3.5 h-3.5" />
            Settings &amp; repertoire
          </div>
          {error && (
            <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs text-rose-300">
              {error}
            </div>
          )}
          <SettingsView
            studies={studies}
            summary={summary}
            settings={settings}
            onRefreshAll={onRefreshAll}
            onReviewConflicts={onReviewConflicts}
          />

          <section className="p-3.5 rounded-xl bg-[#161d26] border border-slate-800 space-y-2">
            <h2 className="text-sm font-semibold text-slate-100">Account</h2>
            <button
              onClick={() => void logout()}
              disabled={busy}
              className="w-full flex items-center justify-center gap-2 py-2 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-xs font-semibold text-slate-200 disabled:opacity-50"
            >
              <LogOut className="w-3.5 h-3.5" />
              Sign out
            </button>
            {!confirmDelete ? (
              <button
                onClick={() => setConfirmDelete(true)}
                className="w-full flex items-center justify-center gap-2 py-2 rounded-lg bg-rose-500/10 hover:bg-rose-500/20 border border-rose-500/30 text-xs font-semibold text-rose-300"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Delete Account &amp; My Data
              </button>
            ) : (
              <div className="p-3 rounded-lg bg-rose-500/10 border border-rose-500/40 space-y-2">
                <div className="flex items-start gap-2 text-[11px] text-rose-200">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>
                    This permanently deletes your account, studies, repertoire, stats, training
                    sessions, puzzle schedule, and attempts. Shared position caches remain.
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    onClick={() => setConfirmDelete(false)}
                    disabled={busy}
                    className="py-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-300"
                  >
                    Cancel
                  </button>
                  <button
                    onClick={() => void deleteAccount()}
                    disabled={busy}
                    className="py-2 rounded-lg bg-rose-600 hover:bg-rose-500 text-xs font-bold text-white disabled:opacity-50"
                  >
                    {busy ? "Deleting…" : "Delete everything"}
                  </button>
                </div>
              </div>
            )}
          </section>

          <footer className="px-1 py-2 text-[10px] text-slate-500 flex flex-wrap items-center justify-between gap-2">
            <button onClick={onPrivacy} className="underline underline-offset-2 hover:text-slate-300">
              Privacy &amp; Legal / Impressum
            </button>
            <a
              href={meta?.repository || "https://github.com"}
              target="_blank"
              rel="noreferrer"
              className="hover:text-slate-300"
            >
              Open Source · GPL-3.0
            </a>
          </footer>
        </div>
      </aside>
    </div>
  );
}
