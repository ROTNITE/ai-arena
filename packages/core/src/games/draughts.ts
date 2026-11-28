import { z } from 'zod';
import { defineGame, draw, emptyConfig, illegal, ongoing, other, win, type GameState, type Seat } from '../game.js';

type Piece = { seat: Seat; king: boolean };
type Board = (Piece | null)[];
type Route = { path: number[]; captured: number[]; king: boolean };
interface State extends GameState {
  board: Board;
  repetitions: Record<string, number>;
  quiet: number;
  last?: { path: string[]; captured: number[]; promotion: boolean };
}

const directions = [[1, 1], [-1, 1], [1, -1], [-1, -1]];
const cell = (i: number) => String.fromCharCode(97 + i % 8) + (Math.floor(i / 8) + 1);
const promote = (i: number, seat: Seat) => Math.floor(i / 8) === (seat === 0 ? 7 : 0);
function offset(i: number, dx: number, dy: number) {
  const x = i % 8 + dx;
  const y = Math.floor(i / 8) + dy;
  return x >= 0 && x < 8 && y >= 0 && y < 8 ? y * 8 + x : -1;
}
function captures(board: Board, position: number, piece: Piece, route: Route): Route[] {
  const continuations: Route[] = [];
  for (const [dx, dy] of directions) {
    let victim = offset(position, dx, dy);
    if (piece.king) while (victim >= 0 && board[victim] === null) victim = offset(victim, dx, dy);
    if (victim < 0 || !board[victim] || board[victim]?.seat === piece.seat || route.captured.includes(victim)) continue;
    for (let target = offset(victim, dx, dy); target >= 0 && board[target] === null; target = offset(target, dx, dy)) {
      const king = piece.king || promote(target, piece.seat);
      const next = [...board];
      next[position] = null;
      next[target] = { seat: piece.seat, king };
      continuations.push(...captures(next, target, { seat: piece.seat, king },
        { path: [...route.path, target], captured: [...route.captured, victim], king }));
      if (!piece.king) break;
    }
  }
  return continuations.length ? continuations : route.captured.length ? [route] : [];
}

export function draughtsMoves(board: Board, seat: Seat): Route[] {
  const pieces = board.flatMap((p, i) => p?.seat === seat ? [{ p, i }] : []);
  const jumps = pieces.flatMap(({ p, i }) => captures(board, i, p, { path: [i], captured: [], king: p.king }));
  if (jumps.length) return jumps;
  return pieces.flatMap(({ p, i }) => directions.flatMap(([dx, dy]) => {
    const routes: Route[] = [];
    if (!p.king && dy !== (seat === 0 ? 1 : -1)) return routes;
    for (let target = offset(i, dx, dy); target >= 0 && board[target] === null; target = offset(target, dx, dy)) {
      routes.push({ path: [i, target], captured: [], king: p.king || promote(target, seat) });
      if (!p.king) break;
    }
    return routes;
  }));
}
export const draughtsPositionKey = (board: Board, turn: Seat) => turn + board.map(p => p === null ? '.' : p.seat === 0 ? (p.king ? 'W' : 'w') : (p.king ? 'B' : 'b')).join('');

export const draughts = defineGame({
  id: 'draughts', title: 'Русские шашки', sides: ['Белые', 'Чёрные'], config: emptyConfig,
  action: z.discriminatedUnion('type', [
    z.strictObject({ type: z.literal('move'), path: z.array(z.string().regex(/^[a-h][1-8]$/)).min(2).max(13) }),
    z.strictObject({ type: z.literal('resign') }),
  ]),
  create(players): State {
    const board: Board = Array.from({ length: 64 }, (_, i) => {
      const x = i % 8;
      const y = Math.floor(i / 8);
      return (x + y) % 2 === 0 && (y < 3 || y > 4) ? { seat: y < 3 ? 0 : 1, king: false } : null;
    });
    return { players, turn: 0, result: ongoing, board, repetitions: { [draughtsPositionKey(board, 0)]: 1 }, quiet: 0 };
  },
  publicView: state => ({ board: structuredClone(state.board), width: 8, height: 8, last: state.last?.path.at(-1), turn: state.turn }),
  legal: state => ({ choices: [...draughtsMoves(state.board, state.turn).map(move => ({ type: 'move', path: move.path.map(cell) })), { type: 'resign' }] }),
  step(state, action) {
    const turn = other(state.turn);
    if (action.type === 'resign') return { ...state, result: win(state.players[turn], 'RESIGN') };
    const route = draughtsMoves(state.board, state.turn).find(move => move.path.map(cell).join(',') === action.path.join(','));
    if (!route) return illegal();
    const board = [...state.board];
    const promotion = route.king && !board[route.path[0]]?.king;
    board[route.path[0]] = null;
    for (const i of route.captured) board[i] = null;
    board[route.path.at(-1)!] = { seat: state.turn, king: route.king };
    const position = draughtsPositionKey(board, turn);
    const repetitions = { ...state.repetitions, [position]: (state.repetitions[position] ?? 0) + 1 };
    const quiet = route.captured.length || promotion ? 0 : state.quiet + 1;
    const result = !draughtsMoves(board, turn).length ? win(state.players[state.turn], 'NO_MOVES')
      : repetitions[position] >= 3 ? draw('THREEFOLD_REPETITION') : quiet >= 80 ? draw('QUIET_MOVE_LIMIT') : ongoing;
    return { ...state, board, turn, repetitions, quiet, result, last: { path: action.path, captured: route.captured, promotion } };
  },
  rules: () => 'Белые начинают; a1 — тёмная клетка. Простая идёт вперёд и бьёт в обе стороны. Дамка идёт и бьёт по длинным диагоналям. Взятие и полное продолжение цепочки обязательны, максимум взятых фигур не требуется. Уже взятые фигуры остаются препятствиями до конца цепочки. Превращение на последнем ряду немедленное. Ничья после троекратного повторения или 40 ходов каждой стороны без взятия и превращения.',
  events: (_before, after) => [{ type: after.result.status === 'win' && after.result.reasonCode === 'RESIGN' ? 'resign' : 'move', ...after.last }],
});
