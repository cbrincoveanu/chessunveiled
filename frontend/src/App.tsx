import { useCallback, useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { api } from "./api";
import { BottomNav, TopHeader } from "./components/BottomNav";
import { ProfileDrawer } from "./components/ProfileDrawer";
import { PrivacyModal, SiteFooter, SiteStatsModal } from "./components/SiteFooter";
import type {
  AuthState,
  Color,
  ConflictFocus,
  MetaInfo,
  NavTab,
  RepertoireSummary,
  SettingsData,
  StudyInfo,
} from "./types";
import { GameCheckView } from "./views/GameCheckView";
import { LandingView } from "./views/LandingView";
import { PuzzlesView } from "./views/PuzzlesView";
import { TrainView } from "./views/TrainView";

export function App() {
  const [auth, setAuth] = useState<AuthState | null>(null);
  const [meta, setMeta] = useState<MetaInfo | null>(null);
  const [tab, setTab] = useState<NavTab>("puzzles");
  const [studies, setStudies] = useState<StudyInfo[]>([]);
  const [summary, setSummary] = useState<RepertoireSummary | null>(null);
  const [settings, setSettings] = useState<SettingsData | null>(null);
  const [profileOpen, setProfileOpen] = useState(false);
  const [privacyOpen, setPrivacyOpen] = useState(false);
  const [statsOpen, setStatsOpen] = useState(false);
  const [conflictFocus, setConflictFocus] = useState<ConflictFocus | null>(null);

  const refreshAll = useCallback(async () => {
    const [studyResponse, settingsResponse] = await Promise.all([
      api.listStudies(),
      api.getSettings(),
    ]);
    setStudies(studyResponse.studies);
    setSummary(studyResponse.summary);
    setSettings(settingsResponse.settings);
  }, []);

  useEffect(() => {
    let cancelled = false;
    void api
      .meta()
      .then((value) => {
        if (!cancelled) setMeta(value);
      })
      .catch(() => {});
    void api
      .me()
      .then(async (value) => {
        if (cancelled) return;
        setAuth(value);
        if (value.authenticated) {
          try {
            await refreshAll();
          } catch {
            // Keep the shell usable; individual views surface API errors.
          }
        }
      })
      .catch(() => {
        if (!cancelled) setAuth({ authenticated: false });
      });
    return () => {
      cancelled = true;
    };
  }, [refreshAll]);

  const signOut = () => {
    setAuth({ authenticated: false });
    setProfileOpen(false);
    setStudies([]);
    setSummary(null);
    setSettings(null);
    setConflictFocus(null);
    setTab("puzzles");
  };

  const changeTab = (next: NavTab) => {
    setTab(next);
    setProfileOpen(false);
  };

  const reviewConflicts = (color: Color) => {
    setProfileOpen(false);
    setTab("train");
    setConflictFocus({ color, nonce: Date.now() });
  };

  if (auth === null) {
    return (
      <div className="min-h-screen bg-[#0b1117] text-slate-100 flex flex-col items-center justify-center gap-3">
        <div className="w-12 h-12 rounded-2xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400 text-2xl font-bold">
          ♞
        </div>
        <div className="text-sm text-slate-300 flex items-center gap-2">
          <Loader2 className="w-4 h-4 animate-spin text-emerald-400" />
          Loading Chess Unveiled…
        </div>
      </div>
    );
  }

  if (!auth.authenticated || !auth.user) {
    return (
      <>
        <LandingView
          meta={meta}
          onPrivacy={() => setPrivacyOpen(true)}
          onStats={() => setStatsOpen(true)}
        />
        {statsOpen && <SiteStatsModal onClose={() => setStatsOpen(false)} />}
        {privacyOpen && <PrivacyModal meta={meta} onClose={() => setPrivacyOpen(false)} />}
      </>
    );
  }

  const totalConflicts = summary
    ? summary.white.conflicts + summary.black.conflicts
    : 0;

  return (
    <div className="min-h-screen bg-[#0f1419] text-slate-100 flex flex-col">
      <TopHeader
        active={tab}
        onChange={changeTab}
        conflictCount={totalConflicts}
        user={auth.user}
        onProfile={() => setProfileOpen((open) => !open)}
        profileOpen={profileOpen}
      />

      <main className="flex-1">
        {tab === "puzzles" && <PuzzlesView />}
        {tab === "train" && (
          <TrainView
            studies={studies}
            summary={summary}
            settings={settings}
            conflictFocus={conflictFocus}
            onConflictFocusHandled={() => setConflictFocus(null)}
            onReviewConflicts={reviewConflicts}
            onOpenSettings={() => setProfileOpen(true)}
            onRefreshAll={refreshAll}
          />
        )}
        {tab === "games" && <GameCheckView settings={settings} />}
      </main>

      <SiteFooter
        meta={meta}
        onPrivacy={() => setPrivacyOpen(true)}
        onStats={() => setStatsOpen(true)}
        compact
      />

      <BottomNav active={tab} onChange={changeTab} conflictCount={totalConflicts} />

      {profileOpen && (
        <ProfileDrawer
          user={auth.user}
          studies={studies}
          summary={summary}
          settings={settings}
          meta={meta}
          onClose={() => setProfileOpen(false)}
          onRefreshAll={refreshAll}
          onSignedOut={signOut}
          onReviewConflicts={reviewConflicts}
          onPrivacy={() => {
            setProfileOpen(false);
            setPrivacyOpen(true);
          }}
        />
      )}
      {statsOpen && <SiteStatsModal onClose={() => setStatsOpen(false)} />}
      {privacyOpen && <PrivacyModal meta={meta} onClose={() => setPrivacyOpen(false)} />}
    </div>
  );
}

export default App;
