import { Chess, DEFAULT_POSITION } from 'chess.js';
import { z } from 'zod';
import { chessTimeControlSchema, chessCategory, chessControlLabel, type ChessTimeControl } from '../chess-clock.js';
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

export function chessPgn(state: GameState, names: [string, string], control?:ChessTimeControl) {
  const board = restoreChess(state as State);
  const safe = (name: string) => name.replace(/["\\\r\n]/g, ' ');
  board.setHeader('White', safe(names[0]));
  board.setHeader('Black', safe(names[1]));
  if(control){
    if(control.mode==='per_move'){board.setHeader('TimeControl','-');board.setHeader('ArenaMoveBudget',String(control.baseSeconds));}
    else board.setHeader('TimeControl',control.stage ? control.stage.afterMoves+'/'+control.baseSeconds+'+'+control.incrementSeconds+':'+control.stage.bonusSeconds+'+'+control.incrementSeconds : control.baseSeconds+'+'+control.incrementSeconds);
    if(control.delaySeconds)board.setHeader('ArenaDelaySeconds',String(control.delaySeconds));
  }
  const result = state.result;
  board.setHeader('Result', result.status === 'ongoing' ? '*' : result.status === 'draw' ? '1/2-1/2' : result.winnerId === state.players[0] ? '1-0' : '0-1');
  return board.pgn();
}

// Derive from the actual move history, not missing pieces in the FEN: en passant
// and captured promoted pieces must be counted correctly. Do not change legacy public event hashes.
export function chessCaptures(state:GameState):[string[],string[]] {
  const captured:[string[],string[]]=[[],[]];
  for(const move of restoreChess(state as State).history({verbose:true}))if(move.captured){
    captured[move.color==='w'?0:1].push(move.color==='w'?move.captured:move.captured.toUpperCase());
  }
  return captured;
}
export function chessCaptureTimeline(snapshots:{revision:number;state:GameState}[]):Record<number,[string[],string[]]> {
  const frames:Record<number,[string[],string[]]>={};
  let board:Chess|undefined,initial='',history:Move[]=[],captureAt:([string[],string[]])[]=[[[],[]]];
  for(const snapshot of snapshots){
    const state=snapshot.state as State;
    if(!board||initial!==state.initialFen){board=new Chess(state.initialFen);initial=state.initialFen;history=[];captureAt=[[[],[]]];}
    let common=0;
    while(common<history.length&&common<state.moves.length&&JSON.stringify(history[common])===JSON.stringify(state.moves[common]))common++;
    while(history.length>common){board.undo();history.pop();captureAt.pop();}
    for(const move of state.moves.slice(common)){
      const applied=board.move(move),prev=captureAt.at(-1)!;
      const next:[string[],string[]]=[[...prev[0]],[...prev[1]]];
      if(applied.captured)next[applied.color==='w'?0:1].push(applied.color==='w'?applied.captured:applied.captured.toUpperCase());
      history.push(move);captureAt.push(next);
    }
    frames[snapshot.revision]=captureAt.at(-1)!;
  }
  return frames;
}
export function chessMovesMade(state:GameState,seat:0|1) {
  const n=(state as State).moves.length;
  return seat===0?Math.ceil(n/2):Math.floor(n/2);
}
export function chessFlagResult(state:GameState,flagged:0|1) {
  const board=new Chess((state as State).fen), opponent=flagged===0?'b':'w';
  const pieces=board.board().flat().filter(piece=>piece!==null);
  const winnerPieces=pieces.filter(piece=>piece.color===opponent&&piece.type!=='k');
  // Article 6.9: no win if the non-flagging side cannot deliver any possible
  // mate. These material cases are provably dead; arbitrary blocked positions
  // may need an arbiter and are outside the engine's material adjudication.
  const bare=winnerPieces.length===0;
  const onlyOneKnight=winnerPieces.length===1&&winnerPieces[0].type==='n';
  const enemyMaterial=pieces.filter(piece=>piece.color!==opponent&&piece.type!=='k');
  const knightCannotMate=onlyOneKnight&&enemyMaterial.every(piece=>piece.type==='q');
  const bishops=pieces.filter(piece=>piece.type==='b');
  const onlySameColorBishops=winnerPieces.length>0&&winnerPieces.every(piece=>piece.type==='b')&&
    !pieces.some(piece=>piece.type==='p'||piece.type==='n')&&new Set(bishops.map(piece=>(piece.square.charCodeAt(0)+Number(piece.square[1]))%2)).size<=1;
  return bare||knightCannotMate||onlySameColorBishops||board.isInsufficientMaterial()?draw('CHESS_FLAG_DRAW'):win(state.players[other(flagged)],'CHESS_FLAG_FALL');
}

export const chess = defineGame({
  id: 'chess', title: 'Шахматы', sides: ['Белые', 'Чёрные'],
  config: z.strictObject({ agreedDraw: z.boolean().default(false),timeControl:chessTimeControlSchema.optional() }), action: actionSchema,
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
      + (config.agreedDraw ? ' Доступно предложение ничьей и отдельный ответ соперника.' : '')
      + (config.timeControl?' Контроль времени: '+chessCategory(config.timeControl)+' ('+chessControlLabel(config.timeControl)+'). '+(config.timeControl.mode==='per_move'?'Отдельный лимит на ход, без проигрыша по времени.':'Общий банк на сторону.')+' Актуальные часы и бюджет в CHESS_CLOCK.':'');
  },
  events(before, after) {
    if (before.moves.length !== after.moves.length) return [{ type: 'move', ...after.lastMove }];
    if (after.result.status !== 'ongoing') return [{ type: 'result', ...after.result }];
    return [{ type: after.resumeTurn !== undefined ? 'offer_draw' : 'decline_draw' }];
  },
});
