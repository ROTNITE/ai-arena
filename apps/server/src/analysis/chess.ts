import { Chess, type Color, type Move, type PieceSymbol } from 'chess.js';
import type { Evaluation } from '../../../../packages/shared/src/evaluation.js';
import { MATE, SearchBudget, exhausted, approximate, clamp } from './math.js';

const weights: Record<PieceSymbol, number> = { p: 100, n: 320, b: 335, r: 500, q: 950, k: 0 };
const ordering = (m: Move, preferred: string) => (m.lan === preferred ? 20000 : 0) +
  (m.promotion ? 800 + weights[m.promotion] : 0) + (m.captured ? 10 * weights[m.captured] - weights[m.piece] : 0);
function staticScore(chess: Chess) {
  const board = chess.board();
  const phase = Math.min(1, board.flat().reduce((s, p) => s + (!p ? 0 : ({ q: 4, r: 2, n: 1, b: 1, p: 0, k: 0 })[p.type]), 0) / 24);
  const pawns = { w: Array<number>(8).fill(0), b: Array<number>(8).fill(0) };
  const bishops = { w: 0, b: 0 };
  const files: Record<Color, number[][]> = { w: Array.from({length: 8}, () => []), b: Array.from({length: 8}, () => []) };
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
    const p = board[y][x];
    if (p?.type === 'p') { pawns[p.color][x]++; files[p.color][x].push(p.color === 'w' ? 6 - y : y - 1); }
  }
  let estimate = 0;
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
    const p = board[y][x];
    if (!p) continue;
    const center = 7 - Math.abs(x - 3.5) - Math.abs(y - 3.5);
    const advance = p.color === 'w' ? 6 - y : y - 1;
    const rival = p.color === 'w' ? 'b' : 'w';
    let bonus = 0;
    if (p.type === 'p') {
      bonus = advance * 6 + center * 3 - Math.max(0, pawns[p.color][x] - 1) * 12;
      if (!(pawns[p.color][x - 1] || pawns[p.color][x + 1])) bonus -= 11;
      if (![x - 1, x, x + 1].some(f => files[rival][f]?.some(h => 5 - h > advance))) bonus += advance ** 2 * (4 - 2 * phase);
    } else if (p.type === 'n') bonus = center * 13 - 34;
    else if (p.type === 'b') { bonus = center * 6 - 12; bishops[p.color]++; }
    else if (p.type === 'r') bonus = (!pawns[p.color][x] ? pawns[rival][x] ? 11 : 21 : 0) + (advance === 5 ? 14 : 0);
    else if (p.type === 'q') bonus = center * (3 - 2 * phase);
    else if (p.type === 'k') bonus = (center * 12 - 32) * (1 - phase) -
      (center * 8 + Math.max(-1, advance) * 18) * phase;
    estimate += (p.color === 'w' ? 1 : -1) * (weights[p.type] + bonus);
  }
  return estimate + (Number(bishops.w >= 2) - Number(bishops.b >= 2)) * 29;
}

export function lightChess(fen: string): Evaluation {
  const chess = new Chess(fen);
  const color = chess.turn() === 'w' ? 1 : -1;
  const budget = new SearchBudget(2500, performance.now() + 360);
  const table = new Map<string, string>();
  function search(depth: number, alpha: number, beta: number, ply: number, quiet: number): number {
    budget.tick();
    const sign = chess.turn() === 'w' ? 1 : -1;
    if (chess.isInsufficientMaterial() || chess.isDrawByFiftyMoves() || chess.isThreefoldRepetition()) return 0;
    const check = chess.isCheck();
    const moves = chess.moves({ verbose: true });
    if (!moves.length) return check ? -MATE + ply : 0;
    const stand = staticScore(chess) * sign;
    if (depth <= 0) {
      if (quiet <= 0) return stand;
      if (!check) {
        if (stand >= beta) return stand;
        alpha = Math.max(alpha, stand);
      }
    }
    let best = depth <= 0 && !check ? stand : -Infinity;
    const key = chess.hash();
    const preferred = table.get(key) ?? '';
    for (const m of moves.filter(m => depth > 0 || check || m.captured || m.promotion)
      .sort((a,b) => ordering(b,preferred) - ordering(a,preferred))) {
      chess.move(m);
      let value: number;
      try { value = -search(depth - 1, -beta, -alpha, ply + 1, depth <= 0 ? quiet - 1 : quiet); }
      finally { chess.undo(); }
      if (value > best) {
        best = value;
        if (depth > 0) table.set(key, m.lan);
      }
      alpha = Math.max(alpha, value);
      if (alpha >= beta) break;
    }
    return best;
  }
  let value = staticScore(chess) * color, completed = 0;
  for (let depth = 1; depth <= 5; depth++) {
    try { value = search(depth, -Infinity, Infinity, 0, 3); completed = depth; }
    catch (error) { if (error !== exhausted) throw error; break; }
    if (Math.abs(value) >= MATE - 20) break;
  }
  const white = Math.round(value * color);
  const mate = Math.abs(value) >= MATE - 20;
  return { method: 'chess-light', nodes: budget.nodes, depth: completed,
    ...(mate ? { mate: { seat: white > 0 ? 0 : 1, moves: Math.max(1, Math.ceil((MATE - Math.abs(value)) / 2)) } } : { centipawns: white }),
    ...approximate(clamp(white / 155, -4.4, 4.4), 0.22) };
}
