"""initial Chess Unveiled schema

Revision ID: 0001_initial
Revises:
Create Date: 2026-12-12
"""

from __future__ import annotations

from alembic import op

revision = "0001_initial"
down_revision = None
branch_labels = None
depends_on = None


UP_SQL = """
CREATE TABLE users (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    lichess_id TEXT UNIQUE NOT NULL,
    lichess_username TEXT NOT NULL,
    encrypted_access_token TEXT NOT NULL,
    token_scopes TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_login_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE sessions (
    session_id_hash TEXT PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_sessions_user ON sessions(user_id);
CREATE INDEX idx_sessions_expiry ON sessions(expires_at);

CREATE TABLE oauth_states (
    state TEXT PRIMARY KEY,
    code_verifier TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX idx_oauth_states_expiry ON oauth_states(expires_at);

CREATE TABLE user_settings (
    user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    settings_json JSONB NOT NULL DEFAULT '{}'::jsonb
);

CREATE TABLE studies (
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    study_id TEXT NOT NULL,
    name TEXT NOT NULL DEFAULT '',
    color_override TEXT CHECK (color_override IN ('white', 'black')),
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    last_synced_at TIMESTAMPTZ,
    chapter_count INTEGER NOT NULL DEFAULT 0,
    position_count INTEGER NOT NULL DEFAULT 0,
    raw_pgn TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, study_id)
);

CREATE TABLE chapters (
    user_id UUID NOT NULL,
    chapter_id TEXT NOT NULL,
    study_id TEXT NOT NULL,
    chapter_order INTEGER NOT NULL,
    name TEXT NOT NULL,
    url TEXT NOT NULL DEFAULT '',
    color TEXT NOT NULL CHECK (color IN ('white', 'black')),
    eco TEXT NOT NULL DEFAULT '',
    opening TEXT NOT NULL DEFAULT '',
    start_fen TEXT NOT NULL,
    first_moves_san TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (user_id, chapter_id),
    FOREIGN KEY (user_id, study_id) REFERENCES studies(user_id, study_id) ON DELETE CASCADE
);
CREATE INDEX idx_chapters_user_study ON chapters(user_id, study_id);

CREATE TABLE repertoire_moves (
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    color TEXT NOT NULL CHECK (color IN ('white', 'black')),
    from_fen TEXT NOT NULL,
    move_uci TEXT NOT NULL,
    move_san TEXT NOT NULL,
    to_fen TEXT NOT NULL,
    is_user_turn BOOLEAN NOT NULL,
    PRIMARY KEY (user_id, color, from_fen, move_uci)
);
CREATE INDEX idx_rep_moves_user_color_from ON repertoire_moves(user_id, color, from_fen);
CREATE INDEX idx_rep_moves_user_color_to ON repertoire_moves(user_id, color, to_fen);

CREATE TABLE repertoire_edge_sources (
    id BIGSERIAL PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    color TEXT NOT NULL CHECK (color IN ('white', 'black')),
    from_fen TEXT NOT NULL,
    move_uci TEXT NOT NULL,
    study_id TEXT NOT NULL,
    chapter_id TEXT NOT NULL,
    chapter_name TEXT NOT NULL,
    chapter_url TEXT NOT NULL DEFAULT '',
    is_mainline BOOLEAN NOT NULL DEFAULT TRUE,
    comment TEXT NOT NULL DEFAULT '',
    arrows_json JSONB NOT NULL DEFAULT '[]'::jsonb,
    ply INTEGER NOT NULL DEFAULT 0,
    FOREIGN KEY (user_id, study_id) REFERENCES studies(user_id, study_id) ON DELETE CASCADE
);
CREATE INDEX idx_edge_sources_lookup ON repertoire_edge_sources(user_id, color, from_fen, move_uci);
CREATE INDEX idx_edge_sources_study ON repertoire_edge_sources(user_id, study_id, chapter_id);

CREATE TABLE explorer_cache (
    cache_key TEXT PRIMARY KEY,
    norm_fen TEXT NOT NULL,
    speeds TEXT NOT NULL,
    ratings TEXT NOT NULL,
    response_json JSONB NOT NULL,
    fetched_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_explorer_cache_fen ON explorer_cache(norm_fen);

CREATE TABLE eval_cache (
    norm_fen TEXT PRIMARY KEY,
    cp INTEGER,
    mate INTEGER,
    best_move_uci TEXT,
    best_move_san TEXT,
    pv_san TEXT NOT NULL DEFAULT '',
    depth INTEGER NOT NULL,
    source TEXT NOT NULL CHECK (source IN ('cloud', 'client_wasm')),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE training_stats (
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    color TEXT NOT NULL CHECK (color IN ('white', 'black')),
    norm_fen TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    correct INTEGER NOT NULL DEFAULT 0,
    missed INTEGER NOT NULL DEFAULT 0,
    streak INTEGER NOT NULL DEFAULT 0,
    last_seen_at TIMESTAMPTZ,
    PRIMARY KEY (user_id, color, norm_fen)
);
CREATE INDEX idx_training_stats_user ON training_stats(user_id, color);

CREATE TABLE training_sessions (
    id BIGSERIAL PRIMARY KEY,
    session_id TEXT UNIQUE NOT NULL,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    color TEXT NOT NULL CHECK (color IN ('white', 'black')),
    study_id TEXT,
    chapter_id TEXT,
    chapter_name TEXT,
    line_san TEXT NOT NULL DEFAULT '',
    book_correct INTEGER NOT NULL DEFAULT 0,
    book_missed INTEGER NOT NULL DEFAULT 0,
    oob_moves INTEGER NOT NULL DEFAULT 0,
    avg_oob_cpl REAL,
    avg_total_cpl REAL,
    good_count INTEGER NOT NULL DEFAULT 0,
    inaccuracy_count INTEGER NOT NULL DEFAULT 0,
    mistake_count INTEGER NOT NULL DEFAULT 0,
    blunder_count INTEGER NOT NULL DEFAULT 0,
    final_eval TEXT,
    finished_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_training_sessions_user_color_time ON training_sessions(user_id, color, finished_at DESC);

CREATE TABLE analysis_snapshots (
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    snapshot_key TEXT NOT NULL,
    kind TEXT NOT NULL,
    color TEXT NOT NULL CHECK (color IN ('white', 'black')),
    scope_key TEXT NOT NULL,
    result_json JSONB NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, snapshot_key)
);

CREATE TABLE puzzles (
    puzzle_id TEXT PRIMARY KEY,
    pre_fen TEXT NOT NULL,
    trigger_uci TEXT,
    start_fen TEXT NOT NULL,
    user_color TEXT NOT NULL CHECK (user_color IN ('white', 'black')),
    solution_json JSONB NOT NULL,
    rating INTEGER,
    plays INTEGER NOT NULL DEFAULT 0,
    themes_json JSONB NOT NULL DEFAULT '[]'::jsonb,
    angle TEXT NOT NULL DEFAULT 'mix',
    difficulty_bucket TEXT NOT NULL DEFAULT 'normal',
    game_id TEXT,
    game_url TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_puzzles_pool ON puzzles(angle, difficulty_bucket, rating);

CREATE TABLE puzzle_srs (
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    puzzle_id TEXT NOT NULL REFERENCES puzzles(puzzle_id) ON DELETE CASCADE,
    status TEXT NOT NULL DEFAULT 'learning',
    attempts INTEGER NOT NULL DEFAULT 0,
    wins INTEGER NOT NULL DEFAULT 0,
    baseline_ms INTEGER NOT NULL,
    best_ms INTEGER,
    last_ms INTEGER,
    target_ms INTEGER NOT NULL,
    fast_threshold_ms INTEGER NOT NULL,
    interval_days INTEGER NOT NULL DEFAULT 1,
    fast_streak INTEGER NOT NULL DEFAULT 0,
    synced_to_lichess BOOLEAN NOT NULL DEFAULT FALSE,
    lichess_rating_diff INTEGER,
    due_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_reviewed_at TIMESTAMPTZ,
    PRIMARY KEY (user_id, puzzle_id)
);
CREATE INDEX idx_puzzle_srs_due ON puzzle_srs(user_id, due_at);

CREATE TABLE puzzle_attempts (
    id BIGSERIAL PRIMARY KEY,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    puzzle_id TEXT NOT NULL REFERENCES puzzles(puzzle_id) ON DELETE CASCADE,
    attempt_no INTEGER NOT NULL,
    is_first_sight BOOLEAN NOT NULL,
    solved BOOLEAN NOT NULL,
    elapsed_ms INTEGER NOT NULL,
    user_plies INTEGER NOT NULL,
    ms_per_ply REAL NOT NULL,
    impulsive_fail BOOLEAN NOT NULL DEFAULT FALSE,
    puzzle_rating INTEGER,
    difficulty_bucket TEXT NOT NULL,
    user_lichess_rating INTEGER,
    lichess_rating_diff INTEGER,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_puzzle_attempts_user_time ON puzzle_attempts(user_id, created_at DESC);
CREATE INDEX idx_puzzle_attempts_user_puzzle ON puzzle_attempts(user_id, puzzle_id);
"""


DOWN_SQL = """
DROP TABLE IF EXISTS puzzle_attempts CASCADE;
DROP TABLE IF EXISTS puzzle_srs CASCADE;
DROP TABLE IF EXISTS puzzles CASCADE;
DROP TABLE IF EXISTS analysis_snapshots CASCADE;
DROP TABLE IF EXISTS training_sessions CASCADE;
DROP TABLE IF EXISTS training_stats CASCADE;
DROP TABLE IF EXISTS eval_cache CASCADE;
DROP TABLE IF EXISTS explorer_cache CASCADE;
DROP TABLE IF EXISTS repertoire_edge_sources CASCADE;
DROP TABLE IF EXISTS repertoire_moves CASCADE;
DROP TABLE IF EXISTS chapters CASCADE;
DROP TABLE IF EXISTS studies CASCADE;
DROP TABLE IF EXISTS user_settings CASCADE;
DROP TABLE IF EXISTS oauth_states CASCADE;
DROP TABLE IF EXISTS sessions CASCADE;
DROP TABLE IF EXISTS users CASCADE;
"""


def upgrade() -> None:
    op.execute(UP_SQL)


def downgrade() -> None:
    op.execute(DOWN_SQL)
