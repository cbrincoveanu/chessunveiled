from __future__ import annotations

import re
from typing import Any
import chess


START_FEN_FULL = chess.STARTING_FEN
START_NORM_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq -"

_LICHESS_DRAW_RE = re.compile(r"\[%(?:cal|csl|clk|emt|eval)\s+[^\]]*\]")
_CAL_RE = re.compile(r"\[%cal\s+([^\]]+)\]")
_CSL_RE = re.compile(r"\[%csl\s+([^\]]+)\]")

_BRUSH_MAP = {
    "G": "green",
    "R": "red",
    "Y": "yellow",
    "B": "blue",
}


def normalize_fen(board_or_fen: chess.Board | str) -> str:
    """Return canonical 4-field FEN (pieces, turn, castling, legal en-passant).

    Using legal en-passant normalization ensures identical positions reached via
    different move orders always share the same key.
    """
    if isinstance(board_or_fen, str):
        board = chess.Board(ensure_full_fen(board_or_fen))
    else:
        board = board_or_fen
    return board.epd()


def ensure_full_fen(fen: str) -> str:
    """Convert a 4-field normalized FEN into a valid 6-field FEN."""
    parts = fen.strip().split()
    if len(parts) == 4:
        return f"{' '.join(parts)} 0 1"
    if len(parts) == 6:
        return " ".join(parts)
    raise ValueError(f"Invalid FEN: {fen!r}")


def turn_color(norm_fen: str) -> str:
    parts = norm_fen.split()
    return "white" if parts[1] == "w" else "black"


def fen_to_lichess_analysis_url(norm_fen: str, color: str = "white") -> str:
    full = ensure_full_fen(norm_fen).replace(" ", "_")
    base = f"https://lichess.org/analysis/{full}"
    if color == "black":
        return f"{base}?color=black"
    return base


def extract_study_id(raw: str) -> str:
    """Extract an 8-char Lichess study ID from a URL or plain ID."""
    s = raw.strip()
    m = re.search(r"lichess\.org/study/([A-Za-z0-9]{8})", s)
    if m:
        return m.group(1)
    m = re.fullmatch(r"([A-Za-z0-9]{8})", s)
    if m:
        return m.group(1)
    raise ValueError(f"Could not extract Lichess study ID from {raw!r}")


def parse_lichess_comment(raw_comment: str) -> tuple[str, list[dict[str, str]]]:
    """Strip Lichess drawing/clock commands into clean text + Chessground shapes."""
    if not raw_comment:
        return "", []

    shapes: list[dict[str, str]] = []
    for match in _CAL_RE.finditer(raw_comment):
        for token in match.group(1).split(","):
            token = token.strip()
            if len(token) == 5 and token[0] in _BRUSH_MAP:
                shapes.append(
                    {
                        "orig": token[1:3],
                        "dest": token[3:5],
                        "brush": _BRUSH_MAP[token[0]],
                    }
                )
    for match in _CSL_RE.finditer(raw_comment):
        for token in match.group(1).split(","):
            token = token.strip()
            if len(token) == 3 and token[0] in _BRUSH_MAP:
                shapes.append(
                    {
                        "orig": token[1:3],
                        "brush": _BRUSH_MAP[token[0]],
                    }
                )

    cleaned = _LICHESS_DRAW_RE.sub("", raw_comment)
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    return cleaned, shapes


def format_line_san(moves_san: list[str], start_ply: int = 0) -> str:
    """Format a sequence of SAN moves with move numbers (e.g. '1. e4 e6 2. d4 d5')."""
    out: list[str] = []
    for idx, san in enumerate(moves_san):
        ply = start_ply + idx
        move_num = (ply // 2) + 1
        if ply % 2 == 0:
            out.append(f"{move_num}. {san}")
        else:
            if idx == 0:
                out.append(f"{move_num}... {san}")
            else:
                out.append(san)
    return " ".join(out)


def score_to_user_cp(cp: int | None, mate: int | None, color: str) -> int:
    """Normalize White-perspective cp/mate into a single sortable integer from `color`'s POV."""
    sign = 1 if color == "white" else -1
    if mate is not None:
        m = mate * sign
        if m > 0:
            return 10000 - min(abs(m), 99) * 10
        return -10000 + min(abs(m), 99) * 10
    if cp is not None:
        return cp * sign
    return 0


def format_eval_label(cp: int | None, mate: int | None) -> str:
    """Format standard White-perspective evaluation label (e.g. '+0.4', '-1.2', '#3')."""
    if mate is not None:
        return f"#{mate}" if mate > 0 else f"-#{abs(mate)}"
    if cp is None:
        return "—"
    val = cp / 100.0
    if abs(val) < 0.05:
        return "0.0"
    return f"{val:+.1f}"


def board_legal_dests(board: chess.Board) -> dict[str, list[str]]:
    """Build Chessground-compatible legal destinations map: {'e2': ['e3', 'e4'], ...}."""
    dests: dict[str, list[str]] = {}
    for move in board.legal_moves:
        orig = chess.square_name(move.from_square)
        dest = chess.square_name(move.to_square)
        lst = dests.setdefault(orig, [])
        if dest not in lst:
            lst.append(dest)
    return dests


def parse_lichess_uci(board: chess.Board, uci: str) -> chess.Move | None:
    """Parse a UCI move from Lichess APIs, normalizing king-captures-rook castling (e1h1 -> e1g1)."""
    castling_map = {
        "e1h1": "e1g1",
        "e1a1": "e1c1",
        "e8h8": "e8g8",
        "e8a8": "e8c8",
    }
    mapped = castling_map.get(uci)
    if mapped:
        try:
            mv_std = chess.Move.from_uci(mapped)
            if mv_std in board.legal_moves and board.is_castling(mv_std):
                return mv_std
        except Exception:
            pass
    try:
        mv = chess.Move.from_uci(uci)
        if mv in board.legal_moves:
            return mv
    except Exception:
        return None
    return None


def uci_to_san(norm_fen: str, uci: str) -> str | None:
    try:
        board = chess.Board(ensure_full_fen(norm_fen))
        move = parse_lichess_uci(board, uci)
        if move is not None:
            return board.san(move)
    except Exception:
        return None
    return None


def pv_uci_to_san(norm_fen: str, pv_uci: list[str], max_moves: int = 6) -> list[str]:
    board = chess.Board(ensure_full_fen(norm_fen))
    result: list[str] = []
    for uci in pv_uci[:max_moves]:
        move = parse_lichess_uci(board, uci)
        if move is None:
            break
        result.append(board.san(move))
        board.push(move)
    return result


def compute_cpl(
    before_cp: int | None,
    before_mate: int | None,
    after_cp: int | None,
    after_mate: int | None,
    mover_color: str,
) -> int:
    """Compute centipawn loss (>= 0) for `mover_color`, clamped sensibly around mates."""
    before = max(-1500, min(1500, score_to_user_cp(before_cp, before_mate, mover_color)))
    after = max(-1500, min(1500, score_to_user_cp(after_cp, after_mate, mover_color)))
    return max(0, before - after)


def game_result_status(board: chess.Board) -> dict[str, Any]:
    if board.is_checkmate():
        winner = "black" if board.turn == chess.WHITE else "white"
        return {"over": True, "reason": "checkmate", "winner": winner}
    if board.is_stalemate():
        return {"over": True, "reason": "stalemate", "winner": None}
    if board.is_insufficient_material():
        return {"over": True, "reason": "insufficient_material", "winner": None}
    if board.can_claim_threefold_repetition():
        return {"over": True, "reason": "repetition", "winner": None}
    return {"over": False, "reason": None, "winner": None}
