"""add dismissed_conflicts table

Revision ID: 0002_dismissed_conflicts
Revises: 0001_initial
Create Date: 2026-12-20
"""

from __future__ import annotations

from alembic import op

revision = "0002_dismissed_conflicts"
down_revision = "0001_initial"
branch_labels = None
depends_on = None


UP_SQL = """
CREATE TABLE dismissed_conflicts (
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    color TEXT NOT NULL CHECK (color IN ('white', 'black')),
    norm_fen TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, color, norm_fen)
);
"""

DOWN_SQL = """
DROP TABLE IF EXISTS dismissed_conflicts;
"""


def upgrade() -> None:
    op.execute(UP_SQL)


def downgrade() -> None:
    op.execute(DOWN_SQL)
