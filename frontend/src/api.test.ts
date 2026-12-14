import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "./api";

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("API client", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("sends the CSRF header and JSON content type on mutations", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ settings: {} }));
    vi.stubGlobal("fetch", fetchMock);

    await api.updateSettings({ sparring_elo: 2100 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [path, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(path).toBe("/api/settings");
    expect(init.method).toBe("PUT");
    expect(init.credentials).toBe("same-origin");
    const headers = init.headers as Headers;
    expect(headers.get("X-Requested-With")).toBe("ChessUnveiled");
    expect(headers.get("Content-Type")).toBe("application/json");
    expect(init.body).toBe(JSON.stringify({ sparring_elo: 2100 }));
  });

  it("surfaces API error details", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(jsonResponse({ detail: "Sign in with Lichess to continue" }, 401));
    vi.stubGlobal("fetch", fetchMock);
    await expect(api.getStats("black")).rejects.toThrow(
      "Sign in with Lichess to continue"
    );
  });

  it("imports the example repertoire as a CSRF-protected POST", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({ imported: [], examples: [], studies: [], errors: [] })
    );
    vi.stubGlobal("fetch", fetchMock);

    await api.importExampleStudies();
    const [path, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(path).toBe("/api/studies/examples/import");
    expect(init.method).toBe("POST");
    const headers = init.headers as Headers;
    expect(headers.get("X-Requested-With")).toBe("ChessUnveiled");
  });

  it("marks a puzzle ready with a CSRF-protected POST", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse({ puzzle_id: "abc12345", ready: true, first_sight: true })
    );
    vi.stubGlobal("fetch", fetchMock);

    await api.puzzleReady("abc12345", "attempt-token");
    const [path, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(path).toBe("/api/puzzles/abc12345/ready");
    expect(init.method).toBe("POST");
    const headers = init.headers as Headers;
    expect(headers.get("X-Requested-With")).toBe("ChessUnveiled");
    expect(JSON.parse(String(init.body))).toEqual({
      attempt_token: "attempt-token",
    });
  });

  it("builds the puzzle move request without exposing secrets", async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ solved: null }));
    vi.stubGlobal("fetch", fetchMock);
    await api.puzzleMove("abc12345", "attempt-token", "e2e4");
    const [path, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(path).toBe("/api/puzzles/abc12345/move");
    expect(JSON.parse(String(init.body))).toEqual({
      attempt_token: "attempt-token",
      move_uci: "e2e4",
    });
    expect(String(init.body)).not.toContain("access_token");
  });
});
