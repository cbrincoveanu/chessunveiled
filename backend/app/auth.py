from __future__ import annotations

import base64
import hashlib
import secrets
from datetime import datetime, timedelta, timezone
from typing import Any
from urllib.parse import urlencode

import httpx
from cryptography.fernet import Fernet, InvalidToken
from fastapi import APIRouter, Depends, HTTPException, Request, Response
from fastapi.responses import RedirectResponse, JSONResponse

from app.config import (
    COOKIE_SECURE,
    LICHESS_CLIENT_ID,
    LICHESS_OAUTH_SCOPES,
    OAUTH_STATE_TTL_MINUTES,
    PUBLIC_BASE_URL,
    SESSION_COOKIE_NAME,
    SESSION_TTL_DAYS,
    public_url,
)
from app.db import db_session

router = APIRouter(prefix="/api/auth", tags=["auth"])


def _fernet() -> Fernet:
    from app.config import SECRET_KEY

    digest = hashlib.sha256(SECRET_KEY.encode("utf-8")).digest()
    return Fernet(base64.urlsafe_b64encode(digest))


def encrypt_token(token: str) -> str:
    return _fernet().encrypt(token.encode("utf-8")).decode("ascii")


def decrypt_token(encrypted: str) -> str:
    try:
        return _fernet().decrypt(encrypted.encode("ascii")).decode("utf-8")
    except (InvalidToken, ValueError) as exc:
        raise HTTPException(status_code=401, detail="Stored Lichess token is unreadable") from exc


def _hash_session(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def _set_session_cookie(response: Response, token: str) -> None:
    response.set_cookie(
        SESSION_COOKIE_NAME,
        token,
        max_age=SESSION_TTL_DAYS * 86400,
        httponly=True,
        secure=COOKIE_SECURE,
        samesite="lax",
        path="/",
    )


def _clear_session_cookie(response: Response) -> None:
    response.delete_cookie(
        SESSION_COOKIE_NAME,
        path="/",
        secure=COOKIE_SECURE,
        httponly=True,
        samesite="lax",
    )


def _create_session(user_id: str) -> str:
    token = secrets.token_urlsafe(48)
    expires_at = datetime.now(timezone.utc) + timedelta(days=SESSION_TTL_DAYS)
    with db_session() as conn:
        conn.execute("DELETE FROM sessions WHERE expires_at <= now()")
        conn.execute(
            "INSERT INTO sessions (session_id_hash, user_id, expires_at) VALUES (%s, %s, %s)",
            (_hash_session(token), user_id, expires_at),
        )
    return token


def _session_user(token: str | None) -> dict[str, Any] | None:
    if not token:
        return None
    with db_session() as conn:
        row = conn.execute(
            """
            SELECT u.id, u.lichess_id, u.lichess_username, u.encrypted_access_token,
                   u.token_scopes
            FROM sessions s
            JOIN users u ON u.id = s.user_id
            WHERE s.session_id_hash = %s AND s.expires_at > now()
            """,
            (_hash_session(token),),
        ).fetchone()
    return row


def get_optional_user(request: Request) -> dict[str, Any] | None:
    return _session_user(request.cookies.get(SESSION_COOKIE_NAME))


def require_user(request: Request) -> dict[str, Any]:
    user = get_optional_user(request)
    if user is None:
        raise HTTPException(status_code=401, detail="Sign in with Lichess to continue")
    return user


def user_token(user: dict[str, Any]) -> str:
    return decrypt_token(user["encrypted_access_token"])


@router.get("/login")
def login() -> RedirectResponse:
    state = secrets.token_urlsafe(32)
    verifier = secrets.token_urlsafe(64)
    challenge = base64.urlsafe_b64encode(
        hashlib.sha256(verifier.encode("ascii")).digest()
    ).decode("ascii").rstrip("=")
    now = datetime.now(timezone.utc)
    with db_session() as conn:
        conn.execute("DELETE FROM oauth_states WHERE expires_at <= now()")
        conn.execute(
            "INSERT INTO oauth_states (state, code_verifier, created_at, expires_at) VALUES (%s, %s, %s, %s)",
            (
                state,
                verifier,
                now,
                now + timedelta(minutes=OAUTH_STATE_TTL_MINUTES),
            ),
        )
    query = urlencode(
        {
            "response_type": "code",
            "client_id": LICHESS_CLIENT_ID,
            "redirect_uri": public_url("/api/auth/callback"),
            "scope": LICHESS_OAUTH_SCOPES,
            "state": state,
            "code_challenge_method": "S256",
            "code_challenge": challenge,
        }
    )
    return RedirectResponse(f"https://lichess.org/oauth?{query}", status_code=302)


@router.get("/callback")
async def callback(request: Request, code: str | None = None, state: str | None = None):
    if not code or not state:
        return JSONResponse({"detail": "Missing OAuth code or state"}, status_code=400)
    with db_session() as conn:
        row = conn.execute(
            "DELETE FROM oauth_states WHERE state = %s AND expires_at > now() RETURNING code_verifier",
            (state,),
        ).fetchone()
    if row is None:
        return JSONResponse({"detail": "Invalid or expired OAuth state"}, status_code=400)

    async with httpx.AsyncClient(timeout=20.0) as client:
        token_response = await client.post(
            "https://lichess.org/api/token",
            data={
                "grant_type": "authorization_code",
                "code": code,
                "redirect_uri": public_url("/api/auth/callback"),
                "client_id": LICHESS_CLIENT_ID,
                "code_verifier": row["code_verifier"],
            },
            headers={"Accept": "application/json"},
        )
        if token_response.status_code != 200:
            return JSONResponse(
                {"detail": f"Lichess token exchange failed (HTTP {token_response.status_code})"},
                status_code=400,
            )
        token_data = token_response.json()
        access_token = str(token_data.get("access_token") or "")
        if not access_token:
            return JSONResponse({"detail": "Lichess did not return an access token"}, status_code=400)
        account_response = await client.get(
            "https://lichess.org/api/account",
            headers={"Authorization": f"Bearer {access_token}"},
        )
        if account_response.status_code != 200:
            return JSONResponse({"detail": "Could not load Lichess account"}, status_code=400)
        account = account_response.json()

    lichess_id = str(account.get("id") or account.get("username") or "").strip().lower()
    lichess_username = str(account.get("username") or lichess_id).strip()
    if not lichess_id:
        return JSONResponse({"detail": "Lichess account has no username"}, status_code=400)

    with db_session() as conn:
        user = conn.execute(
            """
            INSERT INTO users
                (lichess_id, lichess_username, encrypted_access_token, token_scopes, last_login_at)
            VALUES (%s, %s, %s, %s, now())
            ON CONFLICT (lichess_id) DO UPDATE SET
                lichess_username = EXCLUDED.lichess_username,
                encrypted_access_token = EXCLUDED.encrypted_access_token,
                token_scopes = EXCLUDED.token_scopes,
                last_login_at = now()
            RETURNING id
            """,
            (
                lichess_id,
                lichess_username,
                encrypt_token(access_token),
                str(token_data.get("scope") or LICHESS_OAUTH_SCOPES),
            ),
        ).fetchone()
        conn.execute(
            """
            INSERT INTO user_settings (user_id, settings_json)
            VALUES (%s, jsonb_build_object('lichess_username', %s::text))
            ON CONFLICT (user_id) DO UPDATE
            SET settings_json = user_settings.settings_json || jsonb_build_object('lichess_username', %s::text)
            """,
            (user["id"], lichess_username, lichess_username),
        )
        puzzle_rating = ((account.get("perfs") or {}).get("puzzle") or {}).get("rating")
        if puzzle_rating:
            conn.execute(
                """
                UPDATE user_settings
                SET settings_json = settings_json || jsonb_build_object('puzzle_rating', %s::int)
                WHERE user_id = %s
                """,
                (int(puzzle_rating), user["id"]),
            )

    token = _create_session(str(user["id"]))
    response = RedirectResponse("/", status_code=302)
    _set_session_cookie(response, token)
    return response


@router.get("/me")
def me(request: Request) -> dict[str, Any]:
    user = get_optional_user(request)
    if user is None:
        return {"authenticated": False}
    return {
        "authenticated": True,
        "user": {
            "id": str(user["id"]),
            "lichess_id": user["lichess_id"],
            "lichess_username": user["lichess_username"],
        },
    }


async def _revoke_lichess_token(encrypted: str) -> None:
    try:
        token = decrypt_token(encrypted)
        async with httpx.AsyncClient(timeout=8.0) as client:
            await client.delete(
                "https://lichess.org/api/token",
                headers={"Authorization": f"Bearer {token}"},
            )
    except Exception:
        return


@router.post("/logout")
async def logout(request: Request, response: Response) -> dict[str, Any]:
    user = require_user(request)
    await _revoke_lichess_token(user["encrypted_access_token"])
    cookie = request.cookies.get(SESSION_COOKIE_NAME)
    if cookie:
        with db_session() as conn:
            conn.execute(
                "DELETE FROM sessions WHERE session_id_hash = %s", (_hash_session(cookie),)
            )
    _clear_session_cookie(response)
    return {"ok": True}


@router.delete("/account")
async def delete_account(request: Request, response: Response) -> dict[str, Any]:
    user = require_user(request)
    await _revoke_lichess_token(user["encrypted_access_token"])
    with db_session() as conn:
        conn.execute("DELETE FROM users WHERE id = %s", (user["id"],))
    _clear_session_cookie(response)
    return {"ok": True, "deleted": True}

