import {
  ArrowRight,
  BookOpen,
  FileSearch,
  Gauge,
  Code2,
  Puzzle,
  ShieldCheck,
  Swords,
} from "lucide-react";
import type { MetaInfo } from "../types";

const FEATURES = [
  {
    icon: Puzzle,
    title: "Speed-Gated tactics",
    body: "Rolling Woodpecker cycles with a hidden clock and rating-aware mixed difficulty. Two fast solves start a three-day confirmation, then the interval graduates to 45 days and keeps expanding with each fast review.",
  },
  {
    icon: Swords,
    title: "Spar with your openings",
    body: "Your Lichess Studies become a living repertoire. The opponent samples realistic moves, follows your lines, and keeps going out of book.",
  },
  {
    icon: BookOpen,
    title: "One merged overview",
    body: "White and Black studies merge by position, handle transpositions, surface conflicts, and show Lichess Explorer frequencies and gaps.",
  },
  {
    icon: FileSearch,
    title: "Analyze real games",
    body: "Recent Lichess games, an OTB study, or pasted PGNs reveal the exact first deviation — with your planned move and notes.",
  },
];

export function LandingView({
  meta,
  onPrivacy,
  onStats,
}: {
  meta: MetaInfo | null;
  onPrivacy: () => void;
  onStats?: () => void;
}) {
  return (
    <div className="min-h-screen bg-[#0b1117] text-slate-100 flex flex-col">
      <header className="border-b border-slate-800/70">
        <div className="max-w-6xl mx-auto px-4 h-16 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <span className="w-9 h-9 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400 text-xl font-bold">
              ♞
            </span>
            <span className="font-semibold tracking-tight">Chess Unveiled</span>
          </div>
          <a
            href="/api/auth/login"
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-700 text-xs text-slate-300 hover:text-slate-100 hover:bg-slate-800"
          >
            Sign in
            <ArrowRight className="w-3.5 h-3.5" />
          </a>
        </div>
      </header>

      <main className="flex-1">
        <section className="relative overflow-hidden">
          <div className="absolute inset-0 bg-[radial-gradient(circle_at_25%_15%,rgba(16,185,129,0.13),transparent_38%),radial-gradient(circle_at_80%_10%,rgba(56,189,248,0.08),transparent_32%)]" />
          <div className="relative max-w-5xl mx-auto px-4 pt-16 pb-14 sm:pt-24 sm:pb-20 text-center">
            <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 text-emerald-300 text-[11px] font-semibold mb-5">
              <ShieldCheck className="w-3.5 h-3.5" />
              Free forever · Open source · No ads or trackers
            </div>
            <h1 className="text-4xl sm:text-6xl font-black tracking-tight leading-[1.05] max-w-4xl mx-auto">
              Learn your openings.
              <span className="block text-emerald-400">
                Uncover the positions that matter.
              </span>
            </h1>
            <p className="mt-5 max-w-2xl mx-auto text-sm sm:text-base leading-relaxed text-slate-300">
              Your Lichess Studies as a living repertoire sparring partner + Speed-Gated
              Woodpecker SRS. Merge your lines, drill the gaps, solve fast, and check your
              real games.
            </p>
            <div className="mt-8 flex flex-col sm:flex-row items-center justify-center gap-3">
              <a
                href="/api/auth/login"
                className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-6 py-3 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-sm shadow-lg shadow-emerald-950/30 transition"
              >
                Continue with Lichess
                <ArrowRight className="w-4 h-4" />
              </a>
              <a
                href={meta?.repository || "https://github.com"}
                target="_blank"
                rel="noreferrer"
                className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-5 py-3 rounded-xl border border-slate-700 bg-slate-900/70 hover:bg-slate-800 text-sm text-slate-200"
              >
                <Code2 className="w-4 h-4" />
                View the source
              </a>
            </div>
            <p className="mt-4 text-[11px] text-slate-500">
              OAuth2 PKCE · We only request study and puzzle access. No password shared.
            </p>
          </div>
        </section>

        <section className="max-w-6xl mx-auto px-4 pb-16">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {FEATURES.map((feature) => {
              const Icon = feature.icon;
              return (
                <div
                  key={feature.title}
                  className="p-5 rounded-2xl bg-[#111820] border border-slate-800 hover:border-slate-700 transition"
                >
                  <div className="w-9 h-9 rounded-lg bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-center text-emerald-400 mb-3">
                    <Icon className="w-4.5 h-4.5" />
                  </div>
                  <h2 className="font-semibold text-sm">{feature.title}</h2>
                  <p className="mt-1.5 text-xs leading-relaxed text-slate-400">
                    {feature.body}
                  </p>
                </div>
              );
            })}
          </div>

          <div className="mt-5 p-4 rounded-2xl bg-slate-900/50 border border-slate-800 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <Gauge className="w-5 h-5 text-sky-400 shrink-0 mt-0.5" />
              <div>
                <div className="text-sm font-semibold">All analysis stays private or local</div>
                <p className="text-xs text-slate-400 mt-0.5">
                  Cloud evaluations are shared by position only. Misses are evaluated by
                  Stockfish WASM in your browser — no personal engine server.
                </p>
              </div>
            </div>
            <a
              href="/api/auth/login"
              className="text-xs font-semibold text-emerald-300 hover:text-emerald-200 whitespace-nowrap"
            >
              Start training →
            </a>
          </div>
        </section>
      </main>

      <footer className="border-t border-slate-800/70">
        <div className="max-w-6xl mx-auto px-4 py-5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
          <span>♞ Chess Unveiled · GPL-3.0-or-later</span>
          <div className="flex items-center gap-3">
            <a
              href={meta?.repository || "https://github.com"}
              target="_blank"
              rel="noreferrer"
              className="hover:text-slate-300"
            >
              GitHub
            </a>
            {onStats && (
              <button onClick={onStats} className="hover:text-slate-300 underline">
                Site stats
              </button>
            )}
            <button onClick={onPrivacy} className="hover:text-slate-300 underline">
              Privacy &amp; Legal / Impressum
            </button>
          </div>
        </div>
      </footer>
    </div>
  );
}
