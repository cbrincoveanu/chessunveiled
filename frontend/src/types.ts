export type Color = "white" | "black";

export type PuzzleDifficulty =
  | "mixed"
  | "easiest"
  | "easier"
  | "normal"
  | "harder"
  | "hardest";

export type NavTab = "train" | "puzzles" | "games";

export interface AuthUser {
  id: string;
  lichess_id: string;
  lichess_username: string;
}

export interface AuthState {
  authenticated: boolean;
  user?: AuthUser;
}

export interface MetaInfo {
  name: string;
  license: string;
  repository: string;
  operator: {
    name: string;
    contact_email: string;
    address: string;
  };
  hosting: string;
  trackers: boolean;
  ads: boolean;
}

export interface PublicSiteStats {
  total_users: number;
  active_users_24h: number;
  active_users_7d: number;
  puzzles_24h: number;
  puzzles_total: number;
  sparring_rounds_24h: number;
  generated_at: string;
}

export interface ArrowShape {
  orig: string;
  dest?: string;
  brush: "green" | "red" | "yellow" | "blue" | string;
}

export interface EdgeSource {
  study_id: string;
  chapter_id: string;
  chapter_name: string;
  chapter_url: string;
  is_mainline: boolean;
}

export interface ChapterInfo {
  chapter_id: string;
  chapter_order: number;
  name: string;
  url: string;
  color: Color;
  eco: string;
  opening: string;
  start_fen: string;
  first_moves_san: string;
}

export interface StudyInfo {
  study_id: string;
  name: string;
  color_override: Color | null;
  enabled: boolean;
  last_synced_at: string | null;
  chapter_count: number;
  position_count: number;
  created_at: string;
  url: string;
  chapters: ChapterInfo[];
}

export interface ImportableStudy {
  study_id: string;
  name: string;
  created_at?: string;
  already_imported: boolean;
}

export interface ExampleStudy {
  study_id: string;
  label: string;
  name: string;
  color: Color;
  url: string;
  already_imported: boolean;
}

export interface ExampleImportResponse {
  imported: string[];
  examples: ExampleStudy[];
  studies: StudyInfo[];
  summary: RepertoireSummary;
  synced: string[];
  errors: Array<{ study_id: string; error: string }>;
  rebuilt: { chapters: number; edge_sources: number };
}

export interface ColorSummary {
  chapters: number;
  user_positions: number;
  opponent_positions: number;
  total_edges: number;
  conflicts: number;
  dismissed_conflicts?: number;
  transpositions: number;
}

export interface RepertoireSummary {
  white: ColorSummary;
  black: ColorSummary;
}

export interface ConflictFocus {
  color: Color;
  nonce: number;
}

export interface SettingsData {
  explorer_speeds: string[];
  explorer_ratings: number[];
  browser_engine_seconds: number;
  sparring_elo: number;
  out_of_book_moves: number;
  gap_min_reach: number;
  gap_max_ply: number;
  gap_max_api_calls: number;
  lichess_username: string;
  otb_study_id?: string;
  puzzle_angle: string;
  puzzle_rating: number;
}

export interface CacheStats {
  explorer_entries: number;
  eval_cloud_entries: number;
  eval_client_entries: number;
  training_tracked_positions: number;
  puzzle_entries: number;
  puzzle_enrolled: number;
}

export interface ExplorerMove {
  uci: string;
  san: string;
  white: number;
  draws: number;
  black: number;
  total: number;
  freq: number;
  averageRating?: number;
}

export interface ExplorerData {
  white: number;
  draws: number;
  black: number;
  total: number;
  opening: { eco: string; name: string } | null;
  moves: ExplorerMove[];
}

export interface EvalData {
  norm_fen: string;
  cp: number | null;
  mate: number | null;
  label: string;
  best_move_uci: string | null;
  best_move_san: string | null;
  pv_san: string;
  depth: number;
  source: string;
}

export interface EvalLookupResponse {
  eval: EvalData | null;
  missing: boolean;
  depth: number;
}

export interface EvalBatchResponse {
  evals: Record<string, EvalData>;
  missing: string[];
  cached: number;
  depth: number;
}

export interface RepertoireEdge {
  from_fen: string;
  move_uci: string;
  move_san: string;
  to_fen: string;
  is_user_turn: boolean;
  is_mainline: boolean;
  comments: string[];
  arrows: ArrowShape[];
  sources: EdgeSource[];
  min_ply: number;
}

export interface PositionDetail {
  color: Color;
  norm_fen: string;
  full_fen: string;
  turn: Color;
  is_user_turn: boolean;
  is_conflict: boolean;
  is_conflict_dismissed?: boolean;
  in_repertoire: boolean;
  moves: RepertoireEdge[];
  incoming: Array<{
    from_fen: string;
    move_uci: string;
    move_san: string;
    comments: string[];
    arrows: ArrowShape[];
    sources: EdgeSource[];
  }>;
  arrival_comments: string[];
  arrival_arrows: ArrowShape[];
  chapters: EdgeSource[];
  lichess_url: string;
  explorer: ExplorerData | null;
  eval: EvalData | null;
  eval_missing: boolean;
  engine_depth: number;
}

export interface ConflictItem {
  norm_fen: string;
  full_fen: string;
  line_san: string;
  path: Array<{ uci: string; san: string; from_fen: string; to_fen: string }>;
  lichess_url: string;
  dismissed?: boolean;
  moves: Array<{
    move_uci: string;
    move_san: string;
    comments: string[];
    sources: EdgeSource[];
  }>;
}

export interface GapItem {
  norm_fen: string;
  full_fen: string;
  parent_fen: string | null;
  trigger_move_uci: string | null;
  trigger_move_san: string | null;
  move_prob: number;
  move_pct: number;
  games_at_move: number;
  reach_prob: number;
  reach_pct: number;
  ply: number;
  line_san: string;
  path: Array<{ uci: string; san: string; from_fen: string; to_fen: string }>;
  transpositions: number;
  chapter_name: string | null;
  chapter_url: string | null;
  lichess_url: string;
}

export interface GapScanResult {
  color: Color;
  study_id: string | null;
  root_fen: string;
  root_line_san: string;
  speeds: string[];
  ratings: number[];
  min_reach_pct: number;
  positions_scanned: number;
  api_calls_made: number;
  cache_hits: number;
  budget_exhausted: boolean;
  total_gaps: number;
  gaps: GapItem[];
  cached_at?: string;
}

export interface AnalysisJob<T = unknown> {
  job_id: string;
  kind: "gaps";
  status: "running" | "completed" | "failed";
  done: number;
  total: number;
  message: string;
  result: T | null;
  error: string | null;
}

export interface TrainingHistoryMove {
  ply: number;
  actor: "user" | "opponent";
  from_fen: string;
  to_fen: string;
  uci: string;
  san: string;
  in_book: boolean;
  comments: string[];
  arrows: ArrowShape[];
  sources?: EdgeSource[];
  explorer_freq?: number | null;
  source: string;
}

export interface ReviewedMove extends TrainingHistoryMove {
  eval_before: string;
  eval_after: string;
  eval_cp_white: number | null;
  eval_mate_white: number | null;
  best_move_uci: string | null;
  best_move_san: string | null;
  best_pv_san: string;
  cpl: number;
  tag: "good" | "inaccuracy" | "mistake" | "blunder";
}

export interface TrainingFeedback {
  kind: "correct" | "wrong" | "out_of_book";
  move_san?: string;
  played_san?: string;
  played_uci?: string;
  hint_piece_square?: string;
  expected_san?: string;
  expected_uci?: string;
  expected_sans?: string[];
  comments: string[];
  arrows: ArrowShape[];
  sources?: EdgeSource[];
  message: string;
}

export interface TrainingSessionState {
  session_id: string;
  color: Color;
  study_id: string | null;
  chapter_id: string | null;
  opponent_mode: "realistic" | "rusty";
  include_gaps: boolean;
  phase: "in_book" | "out_of_book" | "finished";
  current_fen: string;
  full_fen: string;
  start_fen: string;
  turn: Color;
  legal_dests: Record<string, string[]>;
  in_check: boolean;
  game_over: { over: boolean; reason: string | null; winner: Color | null };
  last_move: { from: string; to: string } | null;
  out_of_book_user_moves: number;
  out_of_book_limit: number;
  sparring_elo: number;
  book_correct: number;
  book_missed: number;
  line_san: string;
  history: TrainingHistoryMove[];
  last_feedback: TrainingFeedback | null;
  awaiting_client_opponent_move: boolean;
  review: {
    verdict?: string;
    summary?: string;
    final_eval?: string;
    final_user_cp?: number;
    avg_oob_cpl: number | null;
    avg_total_cpl: number | null;
    book_correct: number;
    book_missed: number;
    worst_user_move?: ReviewedMove | null;
    moves: ReviewedMove[];
  } | null;
}

export interface GameCheckMove {
  ply: number;
  move_number: number;
  mover_color: Color;
  from_fen: string;
  to_fen: string;
  full_to_fen: string;
  uci: string;
  san: string;
  in_book: boolean;
  is_deviation: boolean;
  comments: string[];
  sources: EdgeSource[];
}

export interface GameCheckResult {
  color: Color;
  headers: {
    white: string;
    black: string;
    event: string;
    date: string;
    result: string;
    opening: string;
    site?: string;
    chapter_name?: string;
  };
  start_fen: string;
  full_start_fen: string;
  total_plies: number;
  book_plies: number;
  deviation: {
    ply: number;
    move_number: number;
    mover_color: Color;
    deviated_by: "user" | "opponent" | "end_of_book";
    from_fen: string;
    full_from_fen: string;
    to_fen: string;
    full_to_fen: string;
    played_uci: string;
    played_san: string;
    expected_moves: Array<{
      move_uci: string;
      move_san: string;
      comments: string[];
      arrows: ArrowShape[];
      sources: EdgeSource[];
    }>;
    lichess_url: string;
    eval_before: string | null;
    eval_after_played: string | null;
    eval_after_expected: string | null;
    played_cpl: number | null;
    best_move_san: string | null;
    best_move_uci: string | null;
    eval_fens: string[];
    eval_pending: boolean;
  } | null;
  moves: GameCheckMove[];
}

export interface BatchGameSummary {
  index: number;
  color: Color;
  white: string;
  black: string;
  result: string;
  date: string;
  event: string;
  chapter_name: string;
  opening: string;
  url: string;
  total_plies: number;
  book_plies: number;
  deviation: {
    ply: number;
    move_number: number;
    deviated_by: "user" | "opponent" | "end_of_book";
    played_san: string;
    played_uci: string;
    from_fen: string;
    expected_sans: string[];
    line_san: string;
    chapter_name: string | null;
    chapter_url: string | null;
    lichess_url: string;
  } | null;
  pgn: string;
}

export interface BatchGameCheckResult {
  source_label: string;
  total_games: number;
  user_deviations: number;
  opponent_deviations: number;
  end_of_book_games: number;
  in_book_games: number;
  top_opponent_deviations: Array<{
    color: Color;
    move_number: number;
    played_san: string;
    line_san: string;
    from_fen: string;
    lichess_url: string;
    chapter_name: string | null;
    chapter_url: string | null;
    count: number;
  }>;
  top_user_deviations: Array<{
    color: Color;
    move_number: number;
    played_sans: string[];
    expected_sans: string[];
    line_san: string;
    from_fen: string;
    lichess_url: string;
    chapter_name: string | null;
    chapter_url: string | null;
    count: number;
  }>;
  games: BatchGameSummary[];
}

export interface ChapterStat {
  study_id: string;
  study_name: string;
  chapter_id: string;
  chapter_name: string;
  chapter_url: string;
  first_moves_san: string;
  total_positions: number;
  seen_positions: number;
  mastered_positions: number;
  problematic_positions: number;
  rusty_positions: number;
  total_attempts: number;
  accuracy_pct: number | null;
  mastery_pct: number;
  rounds_played: number;
  avg_oob_cpl: number | null;
  last_seen_at: string | null;
  days_since: number | null;
  status: "needs_work" | "rusty" | "unseen" | "learning" | "mastered";
}

export interface TroubleSpot {
  norm_fen: string;
  drill_fen: string;
  line_san: string;
  expected_move_san: string;
  expected_move_uci: string;
  expected_moves_san?: string[];
  comments: string[];
  attempts: number;
  correct: number;
  missed: number;
  streak: number;
  accuracy_pct: number;
  status: string;
  last_seen_at: string | null;
  days_since: number | null;
  study_id: string | null;
  chapter_id: string | null;
  chapter_name: string | null;
  chapter_url: string | null;
}

export interface TrainingSessionRecord {
  id: number;
  session_id: string;
  color: Color;
  study_id: string | null;
  chapter_id: string | null;
  chapter_name: string | null;
  line_san: string;
  book_correct: number;
  book_missed: number;
  oob_moves: number;
  avg_oob_cpl: number | null;
  avg_total_cpl: number | null;
  good_count: number;
  inaccuracy_count: number;
  mistake_count: number;
  blunder_count: number;
  final_eval: string | null;
  finished_at: string;
}

export interface TrainingDashboard {
  color: Color;
  overview: {
    total_positions: number;
    unreachable_positions?: number;
    next_unseen?: {
      norm_fen: string;
      drill_fen: string;
      line_san: string;
      study_id: string | null;
      chapter_id: string | null;
      chapter_name: string | null;
    } | null;
    mastery_pct: number;
    mastered: number;
    learning: number;
    rusty: number;
    problematic: number;
    unseen: number;
    total_attempts: number;
    overall_accuracy_pct: number | null;
    daily_streak: number;
    rounds_played: number;
    avg_oob_cpl: number | null;
    activity_14d: Array<{ date: string; count: number }>;
  };
  chapters: ChapterStat[];
  trouble_spots: TroubleSpot[];
  recent_sessions: TrainingSessionRecord[];
}

export interface PuzzleStart {
  attempt_token: string;
  puzzle_id: string;
  pre_fen: string;
  trigger_uci: string | null;
  start_fen: string;
  fen: string;
  user_color: Color;
  orientation: Color;
  first_sight: boolean;
  attempt_no: number;
  hidden: {
    timer: boolean;
    rating: boolean;
    themes: boolean;
    solution: boolean;
  };
}

export interface PuzzleProgress {
  puzzle_id: string;
  solved: null;
  revealed: false;
  fen: string;
  full_fen: string;
  turn: Color;
  first_sight: boolean;
}

export interface PuzzleReadyResponse {
  puzzle_id: string;
  ready: boolean;
  first_sight: boolean;
}

export interface PuzzleResult {
  puzzle_id: string;
  solved: boolean;
  first_sight: boolean;
  attempt_no: number;
  elapsed_ms: number;
  target_ms: number;
  fast_threshold_ms: number;
  is_fast: boolean;
  rating: number | null;
  themes: string[];
  solution_uci: string[];
  solution_san: string[];
  game_url: string | null;
  status: string;
  interval_days: number;
  fast_streak: number;
  due_at: string;
  impulsive_fail: boolean;
  synced_to_lichess: boolean;
  lichess_rating_diff: number | null;
  user_puzzle_rating: number;
  start_fen: string;
  pre_fen: string;
  user_color: Color;
  played_uci?: string;
  expected_uci?: string;
  alternate_mate?: boolean;
  final_fen?: string;
}

export interface PuzzleSpeedBand {
  bucket: string;
  first_attempts: number;
  first_accuracy: number | null;
  first_avg_ms: number | null;
  first_median_ms: number | null;
  repeat_attempts: number;
  repeat_accuracy: number | null;
  repeat_avg_ms: number | null;
  repeat_median_ms: number | null;
  compression_pct: number | null;
}

export type PuzzleAttemptBucket = "1" | "2" | "3" | "4+";

export interface PuzzleSpeedTrendSlice {
  first_attempts: number;
  first_accuracy: number | null;
  first_fast_rate: number | null;
  first_median_ms: number | null;
  first_q1_ms: number | null;
  first_q3_ms: number | null;
  first_solved_count: number;
  first_solved_median_ms: number | null;
  first_solved_q1_ms: number | null;
  first_solved_q3_ms: number | null;
  repeat_attempts: number;
  repeat_accuracy: number | null;
  repeat_fast_rate: number | null;
  repeat_median_ms: number | null;
  repeat_q1_ms: number | null;
  repeat_q3_ms: number | null;
}

export interface PuzzleSpeedWeeklyPoint {
  week_start: string;
  label: string;
  overall: PuzzleSpeedTrendSlice;
  by_band: Record<string, PuzzleSpeedTrendSlice>;
  attempt_counts: Record<PuzzleAttemptBucket, number>;
  band_counts: Record<string, number>;
}

export interface PuzzleRepeatCurvePoint {
  attempts: number;
  solved_count: number;
  accuracy: number | null;
  fast_rate: number | null;
  solved_median_ms: number | null;
  solved_q1_ms: number | null;
  solved_q3_ms: number | null;
}

export interface PuzzleRepeatCurveBand {
  bucket: string;
  points: Record<PuzzleAttemptBucket, PuzzleRepeatCurvePoint>;
}

export interface PuzzleRecentAttempt {
  id: number;
  puzzle_id: string;
  created_at: string;
  attempt_no: number;
  is_first_sight: boolean;
  solved: boolean;
  is_fast: boolean;
  impulsive_fail: boolean;
  elapsed_ms: number;
  baseline_fast_ms: number;
  puzzle_rating: number | null;
  lichess_rating_diff: number | null;
  status: string | null;
  interval_days: number | null;
  is_latest_for_puzzle: boolean;
  game_url: string | null;
}

export interface PuzzleSpeedStats {
  generated_at: string;
  period_days: number;
  bands: PuzzleSpeedBand[];
  weekly_trend: PuzzleSpeedWeeklyPoint[];
  repeat_curve: PuzzleRepeatCurveBand[];
  recent_attempts: PuzzleRecentAttempt[];
  deltas: {
    accuracy_pct: number | null;
    avg_ms: number | null;
    median_ms: number | null;
    attempts: number;
    has_previous_period: boolean;
  };
  totals: {
    attempts_last_14: number;
    accuracy_last_14: number | null;
    avg_ms_last_14: number | null;
    median_ms_last_14: number | null;
    fast_rate_last_14: number | null;
    first_sight_attempts: number;
    repeat_attempts: number;
    first_accuracy_last_14: number | null;
    first_fast_rate_last_14: number | null;
    repeat_accuracy_last_14: number | null;
    first_median_ms_last_14: number | null;
    first_solved_median_ms_last_14: number | null;
    repeat_median_ms_last_14: number | null;
    previous_attempts: number;
    impulsive_misses: number;
    impulsive_rate: number | null;
    enrolled: number;
    confirming: number;
    mastered: number;
    due: number;
  };
}
