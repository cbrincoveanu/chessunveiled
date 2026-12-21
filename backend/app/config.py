from __future__ import annotations

import os
from pathlib import Path

from dotenv import load_dotenv

_THIS_FILE = Path(__file__).resolve()
BACKEND_DIR = _THIS_FILE.parent.parent
PROJECT_ROOT = BACKEND_DIR.parent

load_dotenv(PROJECT_ROOT / ".env")
load_dotenv()


def _as_bool(value: str | None, default: bool = False) -> bool:
    if value is None:
        return default
    return value.strip().lower() in {"1", "true", "yes", "on"}


DATABASE_URL = os.getenv(
    "DATABASE_URL",
    "postgresql://chessunveiled:chessunveiled@127.0.0.1:55432/chessunveiled",
)
SECRET_KEY = os.getenv("SECRET_KEY", "dev-only-change-me-before-deploying")
PUBLIC_BASE_URL = os.getenv("PUBLIC_BASE_URL", "http://localhost:8000").rstrip("/")
LICHESS_CLIENT_ID = os.getenv("LICHESS_CLIENT_ID", "chessunveiled.com").strip()
LICHESS_OAUTH_SCOPES = "study:read puzzle:read puzzle:write"
SESSION_COOKIE_NAME = "cu_session"
SESSION_TTL_DAYS = 90
OAUTH_STATE_TTL_MINUTES = 10
COOKIE_SECURE = _as_bool(os.getenv("COOKIE_SECURE"), PUBLIC_BASE_URL.startswith("https://"))
FRONTEND_DIST_DIR = Path(
    os.getenv("FRONTEND_DIST_DIR", str(PROJECT_ROOT / "frontend" / "dist"))
)
MAX_EVAL_CONTRIBUTIONS = 60
MIN_CONTRIBUTE_EVAL_DEPTH = 18
MIN_LOOKUP_EVAL_DEPTH = 20
OPERATOR_NAME = os.getenv("OPERATOR_NAME", "").strip()
OPERATOR_CONTACT_EMAIL = os.getenv("OPERATOR_CONTACT_EMAIL", "").strip()
OPERATOR_ADDRESS = os.getenv("OPERATOR_ADDRESS", "").strip()
GITHUB_REPOSITORY_URL = os.getenv(
    "GITHUB_REPOSITORY_URL", "https://github.com"
).strip()

DEFAULT_SETTINGS: dict[str, object] = {
    "explorer_speeds": ["rapid", "classical"],
    "explorer_ratings": [1600, 1800, 2000, 2200, 2500],
    "browser_engine_seconds": 1.0,
    "sparring_elo": 2000,
    "out_of_book_moves": 3,
    "gap_min_reach": 0.005,
    "gap_max_ply": 16,
    "gap_max_api_calls": 100,
    "lichess_username": "",
    "otb_study_id": "",
    "puzzle_angle": "mix",
    "puzzle_rating": 1500,
}

EXAMPLE_STUDIES: list[dict[str, str]] = [
    {
        "study_id": "auHwafgy",
        "label": "White vs 1. e4",
        "name": "[Starter] White 1. e4 repertoire",
        "color": "white",
    },
    {
        "study_id": "nqrH65Wl",
        "label": "Black vs 1. e4",
        "name": "[Starter] Black vs 1. e4 repertoire",
        "color": "black",
    },
    {
        "study_id": "pNeGlg5l",
        "label": "Black vs 1. d4",
        "name": "[Starter] Black vs 1. d4 repertoire",
        "color": "black",
    },
]


def public_url(path: str = "") -> str:
    return f"{PUBLIC_BASE_URL}/{path.lstrip('/')}" if path else PUBLIC_BASE_URL
