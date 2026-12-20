import { useEffect, useState } from "react";
import { BarChart3, Code2, ShieldCheck, X } from "lucide-react";
import { api } from "../api";
import type { MetaInfo, PublicSiteStats } from "../types";

export function SiteFooter({
  meta,
  onPrivacy,
  onStats,
  compact = false,
}: {
  meta: MetaInfo | null;
  onPrivacy: () => void;
  onStats?: () => void;
  compact?: boolean;
}) {
  return (
    <footer
      className={`border-t border-slate-800/80 text-[11px] text-slate-500 ${
        compact ? "pb-20 md:pb-4" : ""
      }`}
    >
      <div className="max-w-6xl mx-auto px-4 py-4 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="text-emerald-400">♞ Chess Unveiled</span>
          <span>·</span>
          <span>Free forever</span>
          <span>·</span>
          <a
            href={meta?.repository || "https://github.com"}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 hover:text-slate-300"
          >
            <Code2 className="w-3 h-3" />
            Open Source · GPL-3.0
          </a>
        </div>
        <div className="flex items-center gap-3">
          <span className="inline-flex items-center gap-1">
            <ShieldCheck className="w-3 h-3 text-emerald-500" />
            No trackers · No ads
          </span>
          {onStats && (
            <button onClick={onStats} className="hover:text-slate-300 underline underline-offset-2">
              Site stats
            </button>
          )}
          <button onClick={onPrivacy} className="hover:text-slate-300 underline underline-offset-2">
            Privacy &amp; Legal / Impressum
          </button>
        </div>
      </div>
    </footer>
  );
}

export function SiteStatsModal({ onClose }: { onClose: () => void }) {
  const [stats, setStats] = useState<PublicSiteStats | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api
      .publicStats()
      .then((res) => {
        if (!cancelled) setStats(res);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : "Could not load site stats");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const tiles = stats
    ? [
        { label: "Registered players", value: stats.total_users.toLocaleString() },
        { label: "Active (last 24h)", value: stats.active_users_24h.toLocaleString() },
        { label: "Active (last 7d)", value: stats.active_users_7d.toLocaleString() },
        { label: "Puzzles (last 24h)", value: stats.puzzles_24h.toLocaleString() },
        { label: "Puzzles (all time)", value: stats.puzzles_total.toLocaleString() },
        { label: "Sparring rounds (24h)", value: stats.sparring_rounds_24h.toLocaleString() },
      ]
    : [];

  return (
    <div
      className="fixed inset-0 z-[70] flex items-end sm:items-center justify-center bg-black/65 backdrop-blur-sm p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Anonymous site statistics"
    >
      <div className="w-full sm:max-w-md max-h-[88vh] overflow-y-auto rounded-t-2xl sm:rounded-2xl bg-[#161d26] border border-slate-700 shadow-2xl">
        <div className="sticky top-0 bg-[#161d26]/95 backdrop-blur px-4 py-3 border-b border-slate-800 flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-100 flex items-center gap-2">
            <BarChart3 className="w-4 h-4 text-emerald-400" />
            Site stats
          </h2>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300"
            aria-label="Close"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="p-4 space-y-3 text-xs text-slate-300">
          {error ? (
            <div className="p-3 rounded-lg bg-rose-500/10 border border-rose-500/30 text-rose-300">
              {error}
            </div>
          ) : !stats ? (
            <div className="py-6 text-center text-slate-400 animate-pulse">Loading…</div>
          ) : (
            <div className="grid grid-cols-2 gap-2">
              {tiles.map((tile) => (
                <div
                  key={tile.label}
                  className="p-3 rounded-lg bg-slate-900/70 border border-slate-800"
                >
                  <div className="text-[10px] uppercase tracking-wide text-slate-500">
                    {tile.label}
                  </div>
                  <div className="text-lg font-bold text-emerald-300 tabular-nums mt-0.5">
                    {tile.value}
                  </div>
                </div>
              ))}
            </div>
          )}
          <p className="text-[11px] leading-relaxed text-slate-500">
            Anonymous site-wide totals, cached for 60 seconds. No cookies, trackers, or personal
            data.
          </p>
        </div>
      </div>
    </div>
  );
}

export function PrivacyModal({
  meta,
  onClose,
}: {
  meta: MetaInfo | null;
  onClose: () => void;
}) {
  const operator = meta?.operator;
  return (
    <div
      className="fixed inset-0 z-[70] flex items-end sm:items-center justify-center bg-black/65 backdrop-blur-sm p-0 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Privacy and legal information"
    >
      <div className="w-full sm:max-w-xl max-h-[88vh] overflow-y-auto rounded-t-2xl sm:rounded-2xl bg-[#161d26] border border-slate-700 shadow-2xl">
        <div className="sticky top-0 bg-[#161d26]/95 backdrop-blur px-4 py-3 border-b border-slate-800 flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-100">Privacy &amp; Legal / Impressum</h2>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300"
            aria-label="Close"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="p-4 space-y-4 text-xs leading-relaxed text-slate-300">
          <section className="space-y-1">
            <h3 className="font-semibold text-slate-100">What we store</h3>
            <p>
              Your lowercase Lichess account ID, display name, an encrypted Lichess OAuth
              token, your synced study PGNs, repertoire graph, training statistics, and
              puzzle scheduling data. Your token is encrypted at rest and never exposed to
              the browser.
            </p>
          </section>
          <section className="space-y-1">
            <h3 className="font-semibold text-slate-100">Lichess requests</h3>
            <p>
              Study sync, Explorer lookups, and rating-aware puzzle batches are made with
              your own Lichess token. First-sight puzzle results are reported to Lichess as
              rated attempts. Explorer responses and engine evaluations are cached in a
              shared, cross-user cache keyed only by position; personal data is never placed
              in that cache.
            </p>
          </section>
          <section className="space-y-1">
            <h3 className="font-semibold text-slate-100">Hosting, tracking, ads</h3>
            <p>
              Chess Unveiled runs on Hetzner infrastructure in the EU. There are no trackers,
              advertising pixels, third-party analytics, or third-party cookies. The Site stats
              overlay shows only anonymous aggregate counts from the app database. The session
              cookie is HttpOnly, SameSite=Lax, and used only to keep you signed in.
            </p>
          </section>
          <section className="space-y-1">
            <h3 className="font-semibold text-slate-100">Deleting your data</h3>
            <p>
              Use “Delete Account &amp; My Data” in the account menu. It revokes your Lichess
              token, deletes your account, and cascades all studies, repertoire data, stats,
              training sessions, puzzle schedules, and attempts. Shared position caches
              remain because they contain no user identity.
            </p>
          </section>
          <section className="space-y-1">
            <h3 className="font-semibold text-slate-100">Impressum</h3>
            {operator?.name || operator?.contact_email || operator?.address ? (
              <p className="whitespace-pre-line">
                {[operator?.name, operator?.address, operator?.contact_email]
                  .filter(Boolean)
                  .join("\n")}
              </p>
            ) : (
              <p>
                Operator contact details have not been configured on this deployment. Set
                OPERATOR_NAME, OPERATOR_ADDRESS, and OPERATOR_CONTACT_EMAIL in the server
                environment.
              </p>
            )}
          </section>
          <p className="text-[10px] text-slate-500">
            Chess Unveiled is open source under GPL-3.0-or-later. Lichess is a separate
            service and is not affiliated with this project.
          </p>
        </div>
      </div>
    </div>
  );
}
