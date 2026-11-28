import { describe, expect, test } from 'vitest';
import { Chess } from 'chess.js';
import { games, gameIds } from '../../packages/core/src/registry.js';
import { chessPgn } from '../../packages/core/src/games/chess.js';
import { bestHand } from '../../packages/core/src/games/holdem.js';
import { random } from '../../packages/core/src/random.js';
import { extendedSmokeAction } from '../fixtures/extended-actions.js';
import type { GameId, GameState } from '../../packages/core/src/game.js';

const create = (game: GameId, config = {}) => games[game].createInitialState({ playerIds: ['a', 'b'], seed: 'arena-golden-v1', config });
const step = (game: GameId, state: GameState, action: unknown) => games[game].applyAction(state, state.players[state.turn], action);
const fleet = [
  ['A1', 4], ['F1', 3], ['A3', 3], ['E3', 2], ['H3', 2], ['A5', 2], ['D5', 1], ['F5', 1], ['H5', 1], ['J5', 1],
].map(([start, length]) => ({ start, direction: 'H', length }));
const boards = games.chess;
function move(state: GameState, coordinate: string) {
  return step('chess', state, { type: 'move', from: coordinate.slice(0, 2), to: coordinate.slice(2, 4), promotion: coordinate[4] ?? null });
}
function position(fen: string): GameState {
  return { ...create('chess'), ...{ initialFen: fen, fen, turn: fen.split(' ')[1] === 'w' ? 0 : 1 } };
}

describe('chess', () => {
  test('fool’s mate, SAN and PGN round trip', () => {
    const result = ['f2f3','e7e5','g2g4','d8h4'].reduce(move, create('chess'));
    expect(result.result).toEqual({ status: 'win', winnerId: 'b', reasonCode: 'CHECKMATE' });
    expect(boards.getPublicState(result).lastMove).toMatchObject({ san: 'Qh4#' });
    const reloaded = new Chess();
    reloaded.loadPgn(chessPgn(result, ['A', 'B']));
    expect(reloaded.fen()).toBe(boards.getPublicState(result).fen);
    expect(() => move(result, 'e2e4')).toThrow('ILLEGAL_ACTION');
  });
  test('threefold survives serialization', () => {
    const loop = ['g1f3','g8f6','f3g1','f6g8'];
    const first = loop.reduce(move, create('chess'));
    const second = loop.reduce(move, boards.deserialize(JSON.parse(JSON.stringify(boards.serialize(first)))));
    expect(second.result).toMatchObject({ status: 'draw', reasonCode: 'THREEFOLD_REPETITION' });
  });
  test('castling, en passant, promotion and fifty-move rule', () => {
    expect(boards.getPublicState(move(position('r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1'), 'e1g1')).lastMove).toMatchObject({ san: 'O-O' });
    expect(() => move(position('r3k2r/8/8/8/8/5r2/8/R3K2R w KQkq - 0 1'), 'e1g1')).toThrow('ILLEGAL_ACTION');
    const ep = ['e2e4','a7a6','e4e5','d7d5','e5d6'].reduce(move, create('chess'));
    expect(boards.getPublicState(ep).lastMove).toMatchObject({ san: 'exd6' });
    for (const promotion of ['q','r','b','n']) expect(boards.getPublicState(move(position('7k/P7/8/8/8/8/8/7K w - - 0 1'), 'a7a8' + promotion)).lastMove)
      .toMatchObject({ san: expect.stringContaining('=' + promotion.toUpperCase()) });
    expect(() => move(position('7k/P7/8/8/8/8/8/7K w - - 0 1'), 'a7a8')).toThrow('ILLEGAL_ACTION');
    expect(move(position('7k/8/8/8/8/8/R7/7K w - - 99 50'), 'a2a3').result).toMatchObject({ reasonCode: 'FIFTY_MOVE_RULE' });
  });
  test('stalemate and draw agreement', () => {
    expect(move(position('7k/5K2/8/6Q1/8/8/8/8 w - - 0 1'), 'g5g6').result).toMatchObject({ reasonCode: 'STALEMATE' });
    const offer = step('chess', create('chess', { agreedDraw: true }), { type: 'offer_draw' });
    expect(step('chess', offer, { type: 'accept_draw' }).result).toEqual({ status: 'draw', reasonCode: 'AGREEMENT' });
    expect(step('chess', offer, { type: 'decline_draw' }).turn).toBe(0);
  });
  test('actor binding, draw controls and PGN result headers', () => {
    const initial = create('chess');
    expect(boards.getLegalActions(initial, 'b').choices).toEqual([]);
    expect(() => boards.applyAction(initial, 'b', { type: 'move', from: 'e2', to: 'e4' })).toThrow('ILLEGAL_ACTION');
    expect(() => boards.applyAction(initial, 'a', { type: 'move', from: 'z2', to: 'e4' })).toThrow('SCHEMA_ERROR');
    expect(() => boards.getPlayerView(initial, 'x')).toThrow('ILLEGAL_ACTION');
    expect(() => step('chess', initial, { type: 'offer_draw' })).toThrow('ILLEGAL_ACTION');
    expect(chessPgn(initial, ['A"\nX', 'B'])).toContain('[Result "*"]');
    expect(chessPgn(step('chess', move(initial, 'e2e4'), { type: 'resign' }), ['A', 'B'])).toContain('[Result "1-0"]');
    const enabled = create('chess', { agreedDraw: true });
    expect(boards.getLegalActions(enabled, 'a').choices).toContainEqual({ type: 'offer_draw' });
    const offer = step('chess', enabled, { type: 'offer_draw' });
    expect(boards.getLegalActions(offer, 'b').choices).toHaveLength(3);
    expect(() => move(offer, 'e7e5')).toThrow('ILLEGAL_ACTION');
    expect(boards.getPublicEvents(enabled, offer)).toEqual([{ type: 'offer_draw' }]);
    const accepted = step('chess', offer, { type: 'accept_draw' });
    expect(chessPgn(accepted, ['A', 'B'])).toContain('[Result "1/2-1/2"]');
    const declined = step('chess', offer, { type: 'decline_draw' });
    expect(boards.getPublicEvents(offer, declined)).toEqual([{ type: 'decline_draw' }]);
    expect(() => step('chess', declined, { type: 'offer_draw' })).toThrow('ILLEGAL_ACTION');
  });
});
test('tic-tac-toe win and connect four gravity and win', () => {
  const win = ['A1','B1','A2','B2','A3'].reduce((state, cell) => step('tictactoe', state, { type: 'place', cell }), create('tictactoe'));
  expect(win.result).toMatchObject({ winnerId: 'a' });
  const connect = [1,2,1,2,1,2,1].reduce((state, column) => step('connect4', state, { type: 'drop', column }), create('connect4'));
  expect(connect.result).toMatchObject({ winnerId: 'a' });
  expect(games.connect4.getPublicState(connect).last).toBe(21);
});
test('Reversi has four opening moves and flips', () => {
  const start = create('reversi');
  const choices = games.reversi.getLegalActions(start, 'a').choices!;
  expect(choices).toHaveLength(4);
  const board = games.reversi.getPublicState(step('reversi', start, choices[0])).board as unknown[];
  expect(board.filter(value => value === 0)).toHaveLength(4);
});
test('grid rules reject a reused square or full column and connect four lines in both diagonals', () => {
  const first = step('tictactoe', create('tictactoe'), { type: 'place', cell: 'A1' });
  expect(() => step('tictactoe', first, { type: 'place', cell: 'A1' })).toThrow('ILLEGAL_ACTION');
  let filled = create('connect4');
  for (let count = 0; count < 6; count++) filled = step('connect4', filled, { type: 'drop', column: 1 });
  expect(() => step('connect4', filled, { type: 'drop', column: 1 })).toThrow('ILLEGAL_ACTION');
  for (const column of [0, 8]) expect(() => step('connect4', filled, { type: 'drop', column })).toThrow('ILLEGAL_ACTION');
  const winColumns = [1,2,2,3,4,3,3,4,5,4,4];
  for (const list of [winColumns, winColumns.map(column => 8 - column)]) {
    const diagonal = list.reduce((state, column) => step('connect4', state, { type: 'drop', column }), create('connect4'));
    expect(diagonal.result).toMatchObject({ winnerId: 'a' });
  }
  expect(() => step('reversi', create('reversi'), { type: 'place', cell: 'a1' })).toThrow('ILLEGAL_ACTION');
});
test('reversi emits a pass and ends when neither side can move', () => {
  const board = Array<0 | 1 | null>(64).fill(0);
  board[1] = board[5] = 1;
  board[2] = board[6] = null;
  const initial = { ...create('reversi'), board };
  const pass = step('reversi', initial, { type: 'place', cell: 'c1' });
  expect(pass.turn).toBe(0);
  expect(games.reversi.getPublicEvents(initial, pass)).toContainEqual({ type: 'PASS', seat: 1 });
  const end = step('reversi', pass, { type: 'place', cell: 'g1' });
  expect(end.result).toMatchObject({ winnerId: 'a' });
});
test('draughts promotes mid-capture and requires complete path', () => {
  const board = Array<unknown>(64).fill(null);
  board[41] = { seat: 0, king: false };
  board[50] = { seat: 1, king: false };
  board[45] = { seat: 1, king: false };
  const state = { ...create('draughts'), board, repetitions: {}, quiet: 0 };
  expect(() => step('draughts', state, { type: 'move', path: ['b6','d8'] })).toThrow('ILLEGAL_ACTION');
  const moved = step('draughts', state, { type: 'move', path: ['b6','d8','g5'] });
  expect(moved.result).toMatchObject({ winnerId: 'a' });
});
test('draughts third repetition with two flying kings', () => {
  const board = Array<unknown>(64).fill(null);
  board[0] = { seat: 0, king: true };
  board[31] = { seat: 1, king: true };
  const state = { ...create('draughts'), board, quiet: 0,
    repetitions: { ['0W' + '.'.repeat(30) + 'B' + '.'.repeat(32)]: 1 } };
  const cycle = [['a1', 'b2'], ['h4', 'g5'], ['b2', 'a1'], ['g5', 'h4']];
  const result = [...cycle, ...cycle].reduce<GameState>((position, path) => step('draughts', position, { type: 'move', path }), state);
  expect(result.result).toEqual({ status: 'draw', reasonCode: 'THREEFOLD_REPETITION' });
});
test('battleship private fleet, contact rejection and sink', () => {
  const start = create('battleship');
  const placed = step('battleship', start, { type: 'place_fleet', ships: fleet });
  expect(games.battleship.getPlayerView(placed, 'b').privateStateForActor).toEqual({ fleet: [] });
  const bad = [...fleet]; bad[1] = { start: 'E2', direction: 'H', length: 3 };
  expect(() => step('battleship', placed, { type: 'place_fleet', ships: bad })).toThrow('ILLEGAL_ACTION');
  let state = step('battleship', placed, { type: 'place_fleet', ships: fleet });
  for (const cell of ['A1', 'B1', 'C1', 'D1']) {
    state = step('battleship', state, { type: 'fire', cell });
    expect(state.turn).toBe(0);
  }
  expect(games.battleship.getPublicState(state).last).toEqual({ cell: 'D1', outcome: 'SUNK', length: 4 });
  expect(() => step('battleship', state, { type: 'fire', cell: 'B2' })).toThrow('ILLEGAL_ACTION');
  expect(() => step('battleship', start, { type: 'fire', cell: 'B2' })).toThrow('ILLEGAL_ACTION');
  expect(() => step('battleship', state, { type: 'place_fleet', ships: fleet })).toThrow('ILLEGAL_ACTION');
  expect(() => step('battleship', start, { type: 'place_fleet', ships: [{ start: 'J9', direction: 'V', length: 4 }, ...fleet.slice(1)] })).toThrow('ILLEGAL_ACTION');
  const miss = step('battleship', state, { type: 'fire', cell: 'J10' });
  expect(miss.turn).toBe(1);
  expect(games.battleship.getPublicEvents(state, miss)).toEqual([{ type: 'fire', cell: 'J10', outcome: 'MISS' }]);
});
test('poker hand category order and wheel', () => {
  const ranks = [
    'AH KD 8S 7C 4H 3S 2C', 'AH AD 8S 7C 4H 3S 2C', 'AH AD 8S 8C 4H 3S 2C', 'AH AD AS 7C 4H 3S 2C',
    'AH 2D 3S 4C 5H 9S TC', 'AH KH 8H 7H 4H 3S 2C', 'AH AD AS 8C 8H 3S 2C', 'AH AD AS AC 8H 3S 2C', 'AH 2H 3H 4H 5H 9S TC',
  ].map(cards => bestHand(cards.split(' ')));
  expect(ranks).toEqual([...ranks].sort((a, b) => a - b));
  expect(new Set(ranks).size).toBe(9);
  expect(bestHand('2D 3S 4C 5H 6C 9S TC'.split(' '))).toBeGreaterThan(ranks[4]);
});
test('poker all-in ends the hand and conserves chips', () => {
  const start = create('holdem');
  const actor = start.turn;
  const raised = step('holdem', start, { type: 'all_in' });
  expect(raised.turn).not.toBe(actor);
  const end = step('holdem', raised, { type: 'call' });
  const board = games.holdem.getPublicState(end);
  expect((board.lastHand as { board: string[] }).board).toHaveLength(5);
  expect((board.stacks as number[]).reduce((a, b) => a + b, 0) + Number(board.pot)).toBe(4000);
});
test('poker enforces blinds, rounds and full raise increments', () => {
  const start = create('holdem');
  expect(games.holdem.getLegalActions(start, start.players[start.turn]).bounds).toEqual({ raise_to: { min_total: 40, max_total: 2000 } });
  expect(() => step('holdem', start, { type: 'check' })).toThrow('ILLEGAL_ACTION');
  expect(() => step('holdem', start, { type: 'raise_to', amount: 39 })).toThrow('ILLEGAL_ACTION');
  const raise = step('holdem', start, { type: 'raise_to', amount: 100 });
  expect(games.holdem.getLegalActions(raise, raise.players[raise.turn]).bounds).toEqual({ raise_to: { min_total: 180, max_total: 2000 } });
  const flop = step('holdem', raise, { type: 'call' });
  expect(games.holdem.getPublicState(flop)).toMatchObject({ street: 'flop', pot: 200 });
  expect(flop.turn).not.toBe(start.turn);
  expect(() => step('holdem', flop, { type: 'call' })).toThrow('ILLEGAL_ACTION');
  const bet = step('holdem', flop, { type: 'bet_to', amount: 20 });
  const folded = step('holdem', bet, { type: 'fold' });
  expect(games.holdem.getPublicState(folded).lastHand).toMatchObject({ hand: 1, pot: 200 });
  expect((games.holdem.getPublicState(folded).lastHand as { showdown?: string[] }).showdown).toBeUndefined();
});
test('poker short all-in does not reopen and returns an unmatched contribution', () => {
  const initial = create('holdem');
  const stacks = initial.turn === 0 ? [3935, 35] : [35, 3935];
  const start = { ...initial, stacks };
  const raise = step('holdem', start, { type: 'raise_to', amount: 40 });
  const short = step('holdem', raise, { type: 'all_in' });
  expect(games.holdem.getLegalActions(short, short.players[short.turn]).bounds).toEqual({});
  expect(() => step('holdem', short, { type: 'raise_to', amount: 75 })).toThrow('ILLEGAL_ACTION');
  const called = step('holdem', short, { type: 'call' });
  expect(games.holdem.getPublicState(called).lastHand).toMatchObject({ pot: 110 });
  const shove = step('holdem', start, { type: 'all_in' });
  const capped = step('holdem', shove, { type: 'call' });
  expect(games.holdem.getPublicState(capped).lastHand).toMatchObject({ pot: 110 });
});
test('durak take and end retains attacking seat and draws to six', () => {
  const start = create('durak');
  const attack = games.durak.getLegalActions(start, 'a').choices![0];
  const attacked = step('durak', start, attack);
  const taking = step('durak', attacked, { type: 'take' });
  const next = step('durak', taking, { type: 'end_attack' });
  expect(next.turn).toBe(0);
  expect(games.durak.getPublicState(next)).toMatchObject({ phase: 'LEAD_ATTACK', handSizes: [6, 7], deckSize: 23 });
});
test.each(gameIds)('%s deterministic, immutable and playable to a terminal result', game => {
  let state = create(game);
  const same = create(game);
  expect(state).toEqual(same);
  const next = random('decisions-' + game);
  for (let decision = 0; state.result.status === 'ongoing' && decision < 1024; decision++) {
    const adapter = games[game];
    const actor = state.players[state.turn];
    const legal = adapter.getLegalActions(state, actor);
    const options = legal.choices;
    const action = extendedSmokeAction(game,state,legal,decision) ?? (options ? options[next() % options.length] : { type: 'place_fleet', ships: fleet });
    const snapshot = JSON.stringify(state);
    adapter.validateAction(state, actor, action);
    state = step(game, state, action);
    expect(snapshot).not.toBe(JSON.stringify(state));
    if (game === 'holdem') {
      const board = adapter.getPublicState(state);
      expect((board.stacks as number[]).reduce((a, b) => a + b, 0) + Number(board.pot)).toBe(4000);
      const poker = state as GameState & { deck: string[]; holes: string[][]; board: string[] };
      const cards = [...poker.deck, ...poker.holes.flat(), ...poker.board];
      expect(cards.length).toBe(52 - ({ 0: 0, 3: 1, 4: 2, 5: 3 }[poker.board.length] ?? -1));
      expect(new Set(cards).size).toBe(cards.length);
    }
    if (game === 'durak') {
      const durak = state as GameState & { deck: string[]; hands: string[][]; discard: string[]; table: { attack: string; defense?: string }[] };
      const cards = [...durak.deck, ...durak.hands.flat(), ...durak.discard,
        ...durak.table.flatMap(pair => pair.defense ? [pair.attack, pair.defense] : [pair.attack])];
      expect(cards).toHaveLength(36);
      expect(new Set(cards).size).toBe(36);
    }
  }
  expect(state.result.status).not.toBe('ongoing');
  expect(same).toEqual(create(game));
});
