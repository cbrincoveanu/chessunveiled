import type {
  AnalysisJob,
  AuthState,
  BatchGameCheckResult,
  CacheStats,
  Color,
  ConflictItem,
  EvalBatchResponse,
  EvalData,
  EvalLookupResponse,
  ExampleImportResponse,
  ExampleStudy,
  ExplorerData,
  GapScanResult,
  GameCheckResult,
  ImportableStudy,
  MetaInfo,
  PositionDetail,
  PublicSiteStats,
  PuzzleDifficulty,
  PuzzleProgress,
  PuzzleReadyResponse,
  PuzzleResult,
  PuzzleSpeedStats,
  PuzzleStart,
  RepertoireSummary,
  SettingsData,
  StudyInfo,
  TrainingDashboard,
  TrainingSessionState,
} from "./types";

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  headers.set("X-Requested-With", "ChessUnveiled");
  if (init?.body) headers.set("Content-Type", "application/json");
  const res = await fetch(path, {
    credentials: "same-origin",
    ...init,
    headers,
  });
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try {
      const data = await res.json();
      if (typeof data?.detail === "string") msg = data.detail;
      else if (data?.detail?.message) msg = String(data.detail.message);
    } catch {
      // ignore
    }
    throw new Error(msg);
  }
  return res.json() as Promise<T>;
}

function body(payload: unknown): RequestInit {
  return { method: "POST", body: JSON.stringify(payload) };
}

export interface EvalContribution {
  norm_fen: string;
  cp: number | null;
  mate: number | null;
  best_move_uci: string | null;
  best_move_san: string | null;
  pv_san: string;
  depth: number;
}

export const api = {
  me: () => request<AuthState>("/api/auth/me"),
  meta: () => request<MetaInfo>("/api/meta"),
  publicStats: () => request<PublicSiteStats>("/api/stats/public"),
  logout: () => request<{ ok: boolean }>("/api/auth/logout", { method: "POST" }),
  deleteAccount: () =>
    request<{ ok: boolean; deleted: boolean }>("/api/auth/account", {
      method: "DELETE",
    }),

  health: () =>
    request<{
      status: string;
      database: string;
      cache: CacheStats;
    }>("/api/health"),

  getSettings: () =>
    request<{
      settings: SettingsData;
      cache: CacheStats;
      user: { id: string; lichess_id: string; lichess_username: string };
    }>("/api/settings"),

  updateSettings: (updates: Partial<SettingsData>) =>
    request<{ settings: SettingsData }>("/api/settings", {
      method: "PUT",
      body: JSON.stringify(updates),
    }),

  listStudies: () =>
    request<{ studies: StudyInfo[]; summary: RepertoireSummary }>("/api/studies"),

  importableStudies: () =>
    request<{ studies: ImportableStudy[] }>("/api/studies/importable"),

  exampleStudies: () =>
    request<{ studies: ExampleStudy[] }>("/api/studies/examples"),

  importExampleStudies: () =>
    request<ExampleImportResponse>("/api/studies/examples/import", {
      method: "POST",
    }),

  addStudy: (
    study_id_or_url: string,
    color_override: Color | null = null,
    sync_now = true
  ) =>
    request<{
      studies: StudyInfo[];
      summary: RepertoireSummary;
      sync?: {
        synced: string[];
        errors: Array<{ study_id: string; error: string }>;
      };
    }>("/api/studies", {
      method: "POST",
      body: JSON.stringify({ study_id_or_url, color_override, sync_now }),
    }),

  patchStudy: (
    study_id: string,
    payload: { enabled?: boolean; color_override?: Color | null }
  ) =>
    request<{ studies: StudyInfo[]; summary: RepertoireSummary }>(
      `/api/studies/${encodeURIComponent(study_id)}`,
      { method: "PATCH", body: JSON.stringify(payload) }
    ),

  deleteStudy: (study_id: string) =>
    request<{ studies: StudyInfo[]; summary: RepertoireSummary }>(
      `/api/studies/${encodeURIComponent(study_id)}`,
      { method: "DELETE" }
    ),

  syncStudies: (study_id?: string) =>
    request<{
      synced: string[];
      errors: Array<{ study_id: string; error: string }>;
      studies: StudyInfo[];
      summary: RepertoireSummary;
    }>("/api/studies/sync", {
      method: "POST",
      body: JSON.stringify({ study_id: study_id ?? null }),
    }),

  getPosition: (params: {
    color: Color;
    fen: string;
    study_id?: string | null;
    chapter_id?: string | null;
    include_explorer?: boolean;
    include_eval?: boolean;
  }) => {
    const query = new URLSearchParams({
      color: params.color,
      fen: params.fen,
      include_explorer: String(params.include_explorer ?? true),
      include_eval: String(params.include_eval ?? false),
    });
    if (params.study_id) query.set("study_id", params.study_id);
    if (params.chapter_id) query.set("chapter_id", params.chapter_id);
    return request<PositionDetail>(`/api/repertoire/position?${query.toString()}`);
  },

  getConflicts: (color: Color, study_id?: string | null) => {
    const query = new URLSearchParams({ color });
    if (study_id) query.set("study_id", study_id);
    return request<{ conflicts: ConflictItem[] }>(
      `/api/repertoire/conflicts?${query.toString()}`
    );
  },

  dismissConflict: (color: Color, norm_fen: string) =>
    request<{ norm_fen: string; dismissed: boolean; summary: RepertoireSummary }>(
      "/api/repertoire/conflicts/dismiss",
      body({ color, norm_fen })
    ),

  restoreConflict: (color: Color, norm_fen: string) =>
    request<{ norm_fen: string; dismissed: boolean; summary: RepertoireSummary }>(
      "/api/repertoire/conflicts/restore",
      body({ color, norm_fen })
    ),

  evalPosition: (fen: string, depth?: number) => {
    const query = new URLSearchParams({ fen });
    if (depth) query.set("depth", String(depth));
    return request<EvalLookupResponse>(`/api/eval?${query.toString()}`);
  },

  lookupEvals: (fens: string[], depth?: number) =>
    request<EvalBatchResponse>("/api/eval/cache-batch", {
      method: "POST",
      body: JSON.stringify({ fens, depth: depth ?? null }),
    }),

  contributeEvals: (positions: EvalContribution[]) =>
    request<{ accepted: number; rejected: number; errors: string[] }>(
      "/api/eval/contribute",
      { method: "POST", body: JSON.stringify({ positions }) }
    ),

  explorerPosition: (fen: string) =>
    request<{ explorer: ExplorerData | null; from_cache: boolean }>(
      `/api/explorer?fen=${encodeURIComponent(fen)}`
    ),

  getGapSnapshot: (color: Color, study_id?: string | null, root_fen?: string | null) => {
    const query = new URLSearchParams({ kind: "gaps", color });
    if (study_id) query.set("study_id", study_id);
    if (root_fen) query.set("root_fen", root_fen);
    return request<{ snapshot: GapScanResult | null }>(
      `/api/analysis/snapshot?${query.toString()}`
    );
  },

  startGapScan: (payload: {
    color: Color;
    study_id?: string | null;
    root_fen?: string | null;
    min_reach_prob?: number;
    max_ply?: number;
    max_api_calls?: number;
  }) =>
    request<{ job_id: string }>("/api/analysis/gaps/start", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  getJob: <T,>(jobId: string) =>
    request<AnalysisJob<T>>(
      `/api/analysis/jobs/${encodeURIComponent(jobId)}`
    ),

  startTraining: (payload: {
    color: Color;
    study_id?: string | null;
    chapter_id?: string | null;
    start_fen?: string | null;
    opponent_mode?: "realistic" | "rusty";
    include_gaps?: boolean;
    out_of_book_moves?: number;
    sparring_elo?: number;
  }) => request<TrainingSessionState>("/api/training/start", body(payload)),

  submitTrainingMove: (
    sessionId: string,
    move_uci: string,
    force_out_of_book = false
  ) =>
    request<TrainingSessionState>(
      `/api/training/${encodeURIComponent(sessionId)}/move`,
      body({ move_uci, force_out_of_book })
    ),

  submitOpponentMove: (sessionId: string, move_uci: string) =>
    request<TrainingSessionState>(
      `/api/training/${encodeURIComponent(sessionId)}/opponent-move`,
      body({ move_uci })
    ),

  getTrainingHint: (sessionId: string) =>
    request<{
      available: boolean;
      from_square?: string;
      move_uci?: string;
      move_san?: string;
      expected_sans?: string[];
      comments?: string[];
      arrows?: Array<{ orig: string; dest?: string; brush: string }>;
    }>(`/api/training/${encodeURIComponent(sessionId)}/hint`),

  prepareTrainingReview: (sessionId: string) =>
    request<EvalBatchResponse>(
      `/api/training/${encodeURIComponent(sessionId)}/prepare-review`,
      { method: "POST" }
    ),

  finishTrainingReview: (
    sessionId: string,
    evals?: EvalContribution[]
  ) =>
    request<TrainingSessionState>(
      `/api/training/${encodeURIComponent(sessionId)}/finish`,
      evals && evals.length > 0
        ? { method: "POST", body: JSON.stringify({ evals }) }
        : { method: "POST" }
    ),

  checkGamePgn: (pgn: string, color: Color | null, evaluate_deviation = true) =>
    request<GameCheckResult>(
      "/api/game-check",
      body({ pgn, color, evaluate_deviation })
    ),

  checkLichessGames: (payload: {
    username?: string;
    max_games?: number;
    perf_types?: string[];
  }) =>
    request<BatchGameCheckResult>("/api/game-check/lichess", body(payload)),

  checkStudyGames: (payload: {
    study_id_or_url: string;
    color_override?: Color | null;
    save_default?: boolean;
  }) =>
    request<BatchGameCheckResult>("/api/game-check/study", body(payload)),

  getStats: (color: Color) =>
    request<TrainingDashboard>(
      `/api/stats?color=${encodeURIComponent(color)}`
    ),

  startPuzzle: (payload: {
    angle?: string | null;
    difficulty?: PuzzleDifficulty;
  }) => request<PuzzleStart>("/api/puzzles/start", body(payload)),

  puzzleMove: (puzzleId: string, attemptToken: string, move_uci: string) =>
    request<PuzzleProgress | PuzzleResult>(
      `/api/puzzles/${encodeURIComponent(puzzleId)}/move`,
      body({ attempt_token: attemptToken, move_uci })
    ),

  puzzleReady: (puzzleId: string, attemptToken: string) =>
    request<PuzzleReadyResponse>(
      `/api/puzzles/${encodeURIComponent(puzzleId)}/ready`,
      body({ attempt_token: attemptToken })
    ),

  revealPuzzle: (puzzleId: string, attemptToken: string) =>
    request<PuzzleResult>(
      `/api/puzzles/${encodeURIComponent(puzzleId)}/reveal`,
      body({ attempt_token: attemptToken })
    ),

  getPuzzleSpeedStats: () =>
    request<PuzzleSpeedStats>("/api/puzzles/speed-stats"),
};

export type { EvalData };
