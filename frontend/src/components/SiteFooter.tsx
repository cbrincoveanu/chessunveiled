import { Github, ShieldCheck, X } from "lucide-react";
import type { MetaInfo } from "../types";

export function SiteFooter({
  meta,
  onPrivacy,
  compact = false,
}: {
  meta: MetaInfo | null;
  onPrivacy: () => void;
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
            <Github className="w-3 h-3" />
            Open Source · GPL-3.0
          </a>
        </div>
        <div className="flex items-center gap-3">
          <span className="inline-flex items-center gap-1">
            <ShieldCheck className="w-3 h-3 text-emerald-500" />
            No trackers · No ads
          </span>
          <button onClick={onPrivacy} className="hover:text-slate-300 underline underline-offset-2">
            Privacy &amp; Legal / Impressum
          </button>
        </div>
      </div>
    </footer>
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
              Study sync, Explorer lookups, and personalized puzzle batches are made with
              your own Lichess token. First-sight puzzle results are reported to Lichess as
              rated attempts. Explorer responses and engine evaluations are cached in a
              shared, cross-user cache keyed only by position; personal data is never placed
              in that cache.
            </p>
          </section>
          <section className="space-y-1">
            <h3 className="font-semibold text-slate-100">Hosting, tracking, ads</h3>
            <p>
              Chess Unveiled runs on Hetzner infrastructure in the EU. There are no
              analytics, trackers, advertising pixels, or third-party cookies. The session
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
