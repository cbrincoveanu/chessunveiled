import { Chess } from "chess.js";
import type { EvalData } from "../types";

export interface UciEvaluation {
  cp: number | null;
  mate: number | null;
  depth: number;
  best_move_uci: string | null;
  pv_uci: string[];
}

function fullFen(fen: string): string {
  const parts = fen.trim().split(/\s+/);
  return parts.length === 4 ? `${parts.join(" ")} 0 1` : fen.trim();
}

export function formatEvalLabel(cp: number | null, mate: number | null): string {
  if (mate !== null && mate !== undefined) return mate > 0 ? `#${mate}` : `-#${Math.abs(mate)}`;
  if (cp === null || cp === undefined) return "—";
  const value = cp / 100;
  if (Math.abs(value) < 0.05) return "0.0";
  return `${value > 0 ? "+" : ""}${value.toFixed(1)}`;
}

export function parseUciEvaluation(lines: string[], fen: string): UciEvaluation {
  const whiteToMove = fullFen(fen).split(" ")[1] !== "b";
  let cp: number | null = null;
  let mate: number | null = null;
  let depth = 0;
  let pv: string[] = [];
  let bestMove: string | null = null;

  for (const raw of lines) {
    const line = raw.trim();
    if (line.startsWith("bestmove ")) {
      const token = line.split(/\s+/)[1];
      bestMove = token && token !== "(none)" ? token : null;
      continue;
    }
    if (!line.startsWith("info ") || line.includes(" score ") === false) continue;
    const depthMatch = line.match(/\bdepth\s+(\d+)/);
    if (depthMatch) depth = Number(depthMatch[1]);
    const cpMatch = line.match(/\bscore\s+cp\s+(-?\d+)/);
    const mateMatch = line.match(/\bscore\s+mate\s+(-?\d+)/);
    if (!cpMatch && !mateMatch) continue;
    cp = cpMatch ? Number(cpMatch[1]) : null;
    mate = mateMatch ? Number(mateMatch[1]) : null;
    const pvMatch = line.match(/\bpv\s+(.+)$/);
    pv = pvMatch ? pvMatch[1].trim().split(/\s+/) : [];
  }

  const sign = whiteToMove ? 1 : -1;
  return {
    cp: cp === null ? null : cp * sign,
    mate: mate === null ? null : mate * sign,
    depth,
    best_move_uci: bestMove,
    pv_uci: pv,
  };
}

export function pvToSan(fen: string, pvUci: string[]): string {
  const chess = new Chess(fullFen(fen));
  const sans: string[] = [];
  for (const uci of pvUci.slice(0, 6)) {
    try {
      const move = chess.move({
        from: uci.slice(0, 2),
        to: uci.slice(2, 4),
        promotion: uci.length > 4 ? uci[4] : undefined,
      });
      if (!move) break;
      sans.push(move.san);
    } catch {
      break;
    }
  }
  return sans.join(" ");
}

export function bestMoveToSan(fen: string, uci: string | null): string | null {
  if (!uci) return null;
  try {
    const chess = new Chess(fullFen(fen));
    const move = chess.move({
      from: uci.slice(0, 2),
      to: uci.slice(2, 4),
      promotion: uci.length > 4 ? uci[4] : undefined,
    });
    return move?.san ?? null;
  } catch {
    return null;
  }
}

export function toEvalData(fen: string, evaluation: UciEvaluation): EvalData {
  return {
    norm_fen: fullFen(fen).split(" ").slice(0, 4).join(" "),
    cp: evaluation.cp,
    mate: evaluation.mate,
    label: formatEvalLabel(evaluation.cp, evaluation.mate),
    best_move_uci: evaluation.best_move_uci,
    best_move_san: bestMoveToSan(fen, evaluation.best_move_uci),
    pv_san: pvToSan(fen, evaluation.pv_uci),
    depth: evaluation.depth,
    source: "client_wasm",
  };
}

type Listener = (line: string) => void;

export class BrowserEngine {
  private worker: Worker | null = null;
  private initializing: Promise<void> | null = null;
  private listeners = new Set<Listener>();
  private queue: Promise<unknown> = Promise.resolve();

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;
    const worker = new Worker("/engine/stockfish.js");
    worker.onmessage = (event: MessageEvent) => {
      const data = event.data;
      const text =
        typeof data === "string" ? data : new TextDecoder().decode(data as ArrayBuffer);
      for (const line of text.split(/\r?\n/)) {
        if (!line.trim()) continue;
        for (const listener of [...this.listeners]) listener(line.trim());
      }
    };
    this.worker = worker;
    return worker;
  }

  private send(command: string): void {
    this.ensureWorker().postMessage(command);
  }

  private waitFor(
    predicate: (line: string) => string | null,
    timeoutMs = 20000
  ): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      let done = false;
      const timeout = window.setTimeout(() => {
        if (done) return;
        done = true;
        this.listeners.delete(listener);
        reject(new Error("Browser engine timed out"));
      }, timeoutMs);
      const listener: Listener = (line) => {
        const value = predicate(line);
        if (value === null || done) return;
        done = true;
        window.clearTimeout(timeout);
        this.listeners.delete(listener);
        resolve(value);
      };
      this.listeners.add(listener);
    });
  }

  private async init(): Promise<void> {
    if (this.initializing) return this.initializing;
    this.initializing = (async () => {
      this.ensureWorker();
      const uciok = this.waitFor((line) => (line === "uciok" ? "uciok" : null));
      this.send("uci");
      await uciok;
      const readyok = this.waitFor((line) => (line === "readyok" ? "readyok" : null));
      this.send("isready");
      await readyok;
      this.send("setoption name Threads value 1");
      this.send("setoption name Hash value 32");
    })();
    try {
      await this.initializing;
    } catch (error) {
      this.destroy();
      throw error;
    }
  }

  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.queue.then(operation, operation);
    this.queue = result.then(
      () => undefined,
      () => undefined
    );
    return result;
  }

  playSparringMove(fen: string, elo: number): Promise<string> {
    return this.enqueue(async () => {
      await this.init();
      const clampedElo = Math.max(1320, Math.min(3000, Math.round(elo / 10) * 10));
      this.send("setoption name UCI_LimitStrength value true");
      this.send(`setoption name UCI_Elo value ${clampedElo}`);
      this.send(`position fen ${fullFen(fen)}`);
      const bestmove = this.waitFor((line) => {
        if (!line.startsWith("bestmove ")) return null;
        const token = line.split(/\s+/)[1];
        return token && token !== "(none)" ? token : "__none__";
      });
      this.send("go movetime 350");
      const move = await bestmove;
      // Analysis must never inherit the Elo limiter.
      this.send("setoption name UCI_LimitStrength value false");
      const ready = this.waitFor((line) => (line === "readyok" ? "readyok" : null));
      this.send("isready");
      await ready;
      if (move === "__none__") throw new Error("Browser engine found no legal move");
      return move;
    });
  }

  evaluatePosition(fen: string, seconds = 1): Promise<EvalData> {
    return this.enqueue(async () => {
      await this.init();
      const targetMs = Math.round(Math.max(0.5, Math.min(10, seconds)) * 1000);
      this.send("setoption name UCI_LimitStrength value false");
      this.send("setoption name MultiPV value 1");
      this.send(`position fen ${fullFen(fen)}`);
      const lines: string[] = [];
      const bestmove = this.waitFor(
        (line) => {
          lines.push(line);
          return line.startsWith("bestmove ") ? line : null;
        },
        Math.max(30000, targetMs + 15000)
      );
      this.send(`go movetime ${targetMs}`);
      await bestmove;
      return toEvalData(fen, parseUciEvaluation(lines, fen));
    });
  }

  async evaluatePositions(
    fens: string[],
    seconds: number,
    onProgress?: (done: number, total: number) => void
  ): Promise<EvalData[]> {
    const results: EvalData[] = [];
    for (let index = 0; index < fens.length; index += 1) {
      results.push(await this.evaluatePosition(fens[index], seconds));
      onProgress?.(index + 1, fens.length);
    }
    return results;
  }

  destroy(): void {
    this.worker?.terminate();
    this.worker = null;
    this.initializing = null;
    this.listeners.clear();
  }
}

let singleton: BrowserEngine | null = null;

export function getBrowserEngine(): BrowserEngine {
  if (!singleton) singleton = new BrowserEngine();
  return singleton;
}
