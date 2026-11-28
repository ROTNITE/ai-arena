import type { AnalysisInput, Evaluation } from '../../../../packages/shared/src/evaluation.js';

export const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));

export function split(weights: [number, number, number]): Pick<Evaluation, 'wins' | 'draw'> {
  const total = weights.reduce((sum, n) => sum + n, 0);
  if (total <= 0) return { wins: [50,50], draw: 0 };
  const order = weights.map((w, index) => ({ index, scaled: w / total * 100 }));
  const rounded = order.map(v => Math.floor(v.scaled));
  const left = 100 - rounded.reduce((sum, n) => sum + n, 0);
  order.sort((a, b) => (b.scaled % 1) - (a.scaled % 1) || (a.index === 1 ? -1 : b.index === 1 ? 1 : a.index - b.index));
  for (const part of order.slice(0, left)) rounded[part.index]++;
  return { wins: [rounded[0], rounded[2]], draw: rounded[1] };
}

/** A labeled heuristic: no claim of calibration to the entrants. */
export function approximate(edge: number, drawBase: number) {
  const draw = drawBase * Math.exp(-Math.abs(edge) * 0.8);
  const a = clamp(1 / (1 + Math.exp(-edge)), 0.02, 0.98);
  return split([(1 - draw) * a, draw, (1 - draw) * (1 - a)]);
}

export function finalResult(input: AnalysisInput): Evaluation | undefined {
  const { result, seats } = input;
  if (result.status === 'ongoing') return;
  return { method: 'result', wins: [result.status === 'win' && result.winnerId === seats[0] ? 100 : 0,
    result.status === 'win' && result.winnerId === seats[1] ? 100 : 0], draw: result.status === 'draw' ? 100 : 0 };
}

export const MATE = 10000;
export class SearchBudget {
  nodes = 0;
  constructor(readonly max: number, readonly end = Infinity) {}
  tick() {
    if (++this.nodes > this.max || ((this.nodes & 63) === 1 && performance.now() > this.end)) throw exhausted;
  }
}
export const exhausted = Symbol('analysis budget');

export type SearchResult = { value: number; depth: number; nodes: number };
export function positionalEstimate(result: SearchResult, scale: number, draws: number): Evaluation {
  // A local search reaching a decisive line can still be shallow. Keep uncertainty explicit.
  const edge = clamp(result.value / scale, -4.4, 4.4);
  return { method: 'search', depth: result.depth, nodes: result.nodes,
    ...approximate(edge, draws) };
}
