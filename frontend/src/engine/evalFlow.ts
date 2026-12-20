import { api } from "../api";
import type { EvalContribution } from "../api";
import type { Color, EvalData } from "../types";
import { getBrowserEngine } from "./browserEngine";

function contribution(evaluation: EvalData): EvalContribution {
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
  for (let index = 0; index < items.length; index += 60) {
    const batch = items.slice(index, index + 60).map(contribution);
    if (batch.length > 0) await api.contributeEvals(batch);
  }
}

export async function ensureEval(
  fen: string,
  depth: number,
  label?: string
): Promise<EvalData> {
  const cloud = await api.evalPosition(fen, depth);
  if (cloud.eval) return cloud.eval;
  const local = await getBrowserEngine().evaluatePosition(fen, depth);
  await contributeEvaluations([local]);
  return local;
}

export async function evaluateAndContribute(
  fens: string[],
  depth: number,
  onProgress?: (done: number, total: number, label: string) => void,
  options?: { skipCloudLookup?: boolean }
): Promise<Record<string, EvalData>> {
  const unique = [...new Set(fens)];
  const evaluations: EvalData[] = [];
  const skipCloud = Boolean(options?.skipCloudLookup);
  for (let index = 0; index < unique.length; index += 1) {
    onProgress?.(index, unique.length, `Analyzing position ${index + 1}/${unique.length} in your browser…`);
    if (skipCloud) {
      evaluations.push(await getBrowserEngine().evaluatePosition(unique[index], depth));
    } else {
      const cloud = await api.evalPosition(unique[index], depth);
      if (cloud.eval) {
        evaluations.push(cloud.eval);
      } else {
        evaluations.push(await getBrowserEngine().evaluatePosition(unique[index], depth));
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
