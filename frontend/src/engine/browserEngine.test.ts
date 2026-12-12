import { describe, expect, it } from "vitest";
import {
  formatEvalLabel,
  parseUciEvaluation,
  pvToSan,
  toEvalData,
} from "./browserEngine";

const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
const AFTER_E4 = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - 0 1";

describe("UCI evaluation parser", () => {
  it("parses a White-perspective score and SAN conversion", () => {
    const lines = [
      "info depth 14 seldepth 20 multipv 1 score cp 34 nodes 100 pv e2e4 e7e5 g1f3",
      "info depth 16 seldepth 22 multipv 1 score cp 41 nodes 200 pv e2e4 e7e5 g1f3 b8c6",
      "bestmove e2e4 ponder e7e5",
    ];
    const parsed = parseUciEvaluation(lines, START);
    expect(parsed.cp).toBe(41);
    expect(parsed.depth).toBe(16);
    expect(parsed.best_move_uci).toBe("e2e4");
    expect(parsed.pv_uci).toEqual(["e2e4", "e7e5", "g1f3", "b8c6"]);
    expect(pvToSan(START, parsed.pv_uci)).toBe("e4 e5 Nf3 Nc6");

    const evaluation = toEvalData(START, parsed);
    expect(evaluation.label).toBe("+0.4");
    expect(evaluation.best_move_san).toBe("e4");
    expect(evaluation.source).toBe("client_wasm");
    expect(evaluation.pv_san).toBe("e4 e5 Nf3 Nc6");
  });

  it("normalizes a Black-to-move score to White's perspective", () => {
    const parsed = parseUciEvaluation(
      [
        "info depth 18 score cp 50 pv e7e5",
        "bestmove e7e5",
      ],
      AFTER_E4
    );
    expect(parsed.cp).toBe(-50);
    expect(formatEvalLabel(parsed.cp, parsed.mate)).toBe("-0.5");
  });

  it("handles mate scores and terminal no-move replies", () => {
    const parsed = parseUciEvaluation(
      [
        "info depth 20 score mate 3 pv d1h5 g8f6 h5f7",
        "bestmove d1h5",
      ],
      START
    );
    expect(parsed.mate).toBe(3);
    expect(parsed.cp).toBeNull();
    expect(formatEvalLabel(null, 3)).toBe("#3");

    const blackMate = parseUciEvaluation(
      ["info depth 20 score mate -2 pv e7e5", "bestmove e7e5"],
      AFTER_E4
    );
    expect(blackMate.mate).toBe(2);
    expect(formatEvalLabel(blackMate.cp, blackMate.mate)).toBe("#2");

    const none = parseUciEvaluation(["bestmove (none)"], START);
    expect(none.best_move_uci).toBeNull();
  });

  it("clamps fractional formatting consistently", () => {
    expect(formatEvalLabel(0, null)).toBe("0.0");
    expect(formatEvalLabel(-125, null)).toBe("-1.3");
    expect(formatEvalLabel(null, null)).toBe("—");
  });
});
