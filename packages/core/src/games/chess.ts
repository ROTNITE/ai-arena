import { Chess, DEFAULT_POSITION } from 'chess.js';
import { z } from 'zod';
import { defineGame, draw, illegal, ongoing, other, win, type GameState } from '../game.js';

const square = z.string().regex(/^[a-h][1-8]$/i).transform(value => value.toLowerCase());
const moveSchema = z.strictObject({
  type: z.literal('move'), from: square, to: square,
  promotion: z.enum(['q', 'r', 'b', 'n']).nullish(),
});
const actionSchema = z.discriminatedUnion('type', [
  moveSchema, z.strictObject({ type: z.literal('resign') }),
  z.strictObject({ type: z.literal('offer_draw') }),
  z.strictObject({ type: z.literal('accept_draw') }),
  z.strictObject({ type: z.literal('decline_draw') }),
]);
type Move = { from: string; to: string; promotion?: string };
interface State extends GameState {
  initialFen: string;
  moves: Move[];
  fen: string;
  lastMove?: { from: string; to: string; san: string };
  agreement: boolean;
  offer: boolean;
  resumeTurn?: 0 | 1;
}

export function restoreChess(state: Pick<State, 'initialFen' | 'moves'>) {
  const board = new Chess(state.initialFen);
  for (const move of state.moves) board.move(move);
  return board;
}

export function chessPgn(state: GameState, names: [string, string]) {
  const board = restoreChess(state as State);
  const safe = (name: string) => name.replace(/["\\\r\n]/g, ' ');
  board.setHeader('White', safe(names[0]));
  board.setHeader('Black', safe(names[1]));
  const result = state.result;
  board.setHeader('Result', result.status === 'ongoing' ? '*' : result.status === 'draw' ? '1/2-1/2' : result.winnerId === state.players[0] ? '1-0' : '0-1');
  return board.pgn();
}

export const chess = defineGame({
  id: 'chess', title: 'Шахматы', sides: ['Белые', 'Чёрные'],
  config: z.strictObject({ agreedDraw: z.boolean().default(false) }), action: actionSchema,
  create(players, _seed, config): State {
    return { players, turn: 0, initialFen: DEFAULT_POSITION, fen: DEFAULT_POSITION,
      moves: [], result: ongoing, agreement: config.agreedDraw, offer: false };
  },
  publicView(state) {
    const board = new Chess(state.fen);
    const checkedKing = board.isCheck()
      ? board.board().flat().find(piece => piece?.type === 'k' && piece.color === board.turn())?.square
      : undefined;
    return { fen: state.fen, lastMove: state.lastMove, checkedKing, drawOffer: state.resumeTurn !== undefined };
  },
  legal(state) {
    if (state.resumeTurn !== undefined) return { choices: [{ type: 'accept_draw' }, { type: 'decline_draw' }, { type: 'resign' }] };
    const board = new Chess(state.fen);
    const moves = board.moves({ verbose: true }).sort((a, b) => a.lan < b.lan ? -1 : a.lan > b.lan ? 1 : 0);
    return { choices: [
      ...moves.map(({ from, to, promotion }) => ({ type: 'move', from, to, promotion: promotion ?? null })),
      { type: 'resign' }, ...(state.agreement && !state.offer ? [{ type: 'offer_draw' }] : []),
    ] };
  },
  step(state, action) {
    if (action.type === 'resign') return { ...state, result: win(state.players[other(state.turn)], 'RESIGN') };
    if (state.resumeTurn !== undefined) {
      if (action.type === 'accept_draw') return { ...state, result: draw('AGREEMENT') };
      if (action.type === 'decline_draw') return { ...state, turn: state.resumeTurn, resumeTurn: undefined };
      return illegal();
    }
    if (action.type === 'offer_draw' && state.agreement && !state.offer) {
      return { ...state, offer: true, resumeTurn: state.turn, turn: other(state.turn) };
    }
    if (action.type !== 'move') return illegal();
    const board = restoreChess(state);
    const move = { from: action.from, to: action.to, ...(action.promotion ? { promotion: action.promotion } : {}) };
    const legal = board.moves({ verbose: true }).find(option =>
      option.from === move.from && option.to === move.to && option.promotion === move.promotion);
    if (!legal) return illegal();
    const applied = board.move(move);
    const moves = [...state.moves, move];
    const result = board.isCheckmate() ? win(state.players[state.turn], 'CHECKMATE')
      : board.isStalemate() ? draw('STALEMATE')
      : board.isInsufficientMaterial() ? draw('INSUFFICIENT_MATERIAL')
      : board.isThreefoldRepetition() ? draw('THREEFOLD_REPETITION')
      : board.isDrawByFiftyMoves() ? draw('FIFTY_MOVE_RULE')
      : moves.length >= 400 ? draw('HOUSE_MOVE_LIMIT') : ongoing;
    return { ...state, result, turn: other(state.turn), moves, fen: board.fen(), offer: false,
      lastMove: { from: applied.from, to: applied.to, san: applied.san } };
  },
  rules(config) {
    return 'Стандартные шахматы, белые ходят первыми. Ход задаётся полями from и to (a1–h8). При превращении укажи promotion: q, r, b или n. Рокировка указывается ходом короля. Мат или сдача заканчивают партию. Пат, недостаток материала, троекратное повторение, 50 ходов без взятия и хода пешки либо лимит 200 полных ходов дают ничью.'
      + (config.agreedDraw ? ' Доступно предложение ничьей и отдельный ответ соперника.' : '');
  },
  events(before, after) {
    if (before.moves.length !== after.moves.length) return [{ type: 'move', ...after.lastMove }];
    if (after.result.status !== 'ongoing') return [{ type: 'result', ...after.result }];
    return [{ type: after.resumeTurn !== undefined ? 'offer_draw' : 'decline_draw' }];
  },
});
