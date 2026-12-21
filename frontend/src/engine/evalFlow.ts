import { api } from "../api";
import type { EvalContribution } from "../api";
import type { Color, EvalData } from "../types";
import { getBrowserEngine } from "./browserEngine";

export const MIN_CONTRIBUTE_EVAL_DEPTH = 18;

export function toEvalContribution(evaluation: EvalData): EvalContribution {
  return {
    norm_fen: evaluation.norm_fen,
    cp: evaluation.cp,
    mate: evaluation.mate,
    best_move_uci: evaluation.best_move_uci,
    best_move_san: evaluation.best_move_san,
    pv_san: evaluation.pv_san,
    depth: evaluation.depth,
  };
}

export async function contributeEvaluations(items: EvalData[]): Promise<void> {
  const qualified = items.filter((item) => item.depth >= MIN_CONTRIBUTE_EVAL_DEPTH);
  for (let index = 0; index < qualified.length; index += 60) {
    const batch = qualified.slice(index, index + 60).map(toEvalContribution);
    if (batch.length > 0) await api.contributeEvals(batch);
  }
}

export async function ensureEval(
  fen: string,
  seconds: number,
  _label?: string
): Promise<EvalData> {
  const cloud = await api.evalPosition(fen);
  if (cloud.eval) return cloud.eval;
  const local = await getBrowserEngine().evaluatePosition(fen, seconds);
  await contributeEvaluations([local]);
  return local;
}

export async function evaluateAndContribute(
  fens: string[],
  seconds: number,
  onProgress?: (done: number, total: number, label: string) => void,
  options?: { skipCloudLookup?: boolean }
): Promise<Record<string, EvalData>> {
  const unique = [...new Set(fens)];
  const evaluations: EvalData[] = [];
  const skipCloud = Boolean(options?.skipCloudLookup);
  for (let index = 0; index < unique.length; index += 1) {
    onProgress?.(index, unique.length, `Analyzing position ${index + 1}/${unique.length} in your browser…`);
    if (skipCloud) {
      evaluations.push(await getBrowserEngine().evaluatePosition(unique[index], seconds));
    } else {
      const cloud = await api.evalPosition(unique[index]);
      if (cloud.eval) {
        evaluations.push(cloud.eval);
      } else {
        evaluations.push(await getBrowserEngine().evaluatePosition(unique[index], seconds));
      }
    }
    onProgress?.(index + 1, unique.length, `Analyzed ${index + 1}/${unique.length}`);
  }
  await contributeEvaluations(evaluations.filter((item) => item.source === "client_wasm"));
  return Object.fromEntries(evaluations.map((item) => [item.norm_fen, item]));
}

export function scoreToUserCp(
  cp: number | null,
  mate: number | null,
  color: Color
): number {
  const sign = color === "white" ? 1 : -1;
  if (mate !== null && mate !== undefined) {
    const value = mate * sign;
    return value > 0
      ? 10000 - Math.min(Math.abs(value), 99) * 10
      : -10000 + Math.min(Math.abs(value), 99) * 10;
  }
  return (cp ?? 0) * sign;
}

export function computeCpl(
  before: EvalData,
  after: EvalData,
  moverColor: Color
): number {
  const start = Math.max(
    -1500,
    Math.min(1500, scoreToUserCp(before.cp, before.mate, moverColor))
  );
  const end = Math.max(
    -1500,
    Math.min(1500, scoreToUserCp(after.cp, after.mate, moverColor))
  );
  return Math.max(0, start - end);
}
