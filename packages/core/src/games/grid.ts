import { z } from 'zod';
import { defineGame, draw, emptyConfig, illegal, ongoing, other, win, type GameState, type Seat } from '../game.js';

type Cell = Seat | null;
interface Grid extends GameState {
  board: Cell[];
  last?: number;
  passed?: Seat;
}

const lineDirections = [[1, 0], [0, 1], [1, 1], [1, -1]];
const allDirections = [...lineDirections, ...lineDirections.map(([x, y]) => [-x, -y])];
const inside = (x: number, y: number, w: number, h: number) => x >= 0 && x < w && y >= 0 && y < h;

function connectStep(state: Grid, index: number, width: number, height: number, target: number): Grid {
  if (state.board[index] !== null) return illegal();
  const board = [...state.board];
  const turn = state.turn;
  board[index] = turn;
  const x = index % width;
  const y = Math.floor(index / width);
  const isWin = lineDirections.some(([dx, dy]) => {
    let count = 1;
    for (const sign of [1, -1]) {
      for (let n = 1; n < target; n++) {
        const cx = x + dx * sign * n;
        const cy = y + dy * sign * n;
        if (!inside(cx, cy, width, height) || board[cy * width + cx] !== turn) break;
        count++;
      }
    }
    return count >= target;
  });
  return { ...state, board, last: index, turn: other(turn),
    result: isWin ? win(state.players[turn], 'LINE') : board.includes(null) ? ongoing : draw('FULL_BOARD') };
}

const createGrid = (length: number, players: [string, string]): Grid =>
  ({ players, turn: 0, board: Array<Cell>(length).fill(null), result: ongoing });
const coordinate = (i: number, width: number) => String.fromCharCode(65 + i % width) + (Math.floor(i / width) + 1);
const cellIndex = (cell: string, width: number) => (Number(cell.slice(1)) - 1) * width + cell.toUpperCase().charCodeAt(0) - 65;
const gridView = (state: Grid, width: number, height: number) =>
  ({ board: [...state.board], width, height, last: state.last, turn: state.turn });
const gridEvents = (_before: Grid, after: Grid) => [
  { type: 'place', index: after.last },
  ...(after.passed === undefined ? [] : [{ type: 'PASS', seat: after.passed }]),
];

export const tictactoe = defineGame({
  id: 'tictactoe', title: 'Крестики-нолики', sides: ['X', 'O'], config: emptyConfig,
  action: z.strictObject({ type: z.literal('place'), cell: z.string().regex(/^[A-C][1-3]$/) }),
  create: players => createGrid(9, players),
  publicView: state => gridView(state, 3, 3),
  legal: state => ({ choices: state.board.flatMap((cell, i) => cell === null ? [{ type: 'place', cell: coordinate(i, 3) }] : []) }),
  step: (state, action) => connectStep(state, cellIndex(action.cell, 3), 3, 3, 3),
  rules: () => 'На поле A1–C3 (A1 снизу слева) поставь свою фишку в пустую клетку. X начинает. Три подряд в любом направлении выигрывают. Заполненное поле без линии — ничья.',
  events: gridEvents,
});

export const connect4 = defineGame({
  id: 'connect4', title: 'Четыре в ряд', sides: ['RED', 'YELLOW'], config: emptyConfig,
  action: z.strictObject({ type: z.literal('drop'), column: z.number().int() }),
  create: players => createGrid(42, players),
  publicView: state => gridView(state, 7, 6),
  legal: state => ({ choices: Array.from({ length: 7 }, (_, i) => i).filter(i => state.board[35 + i] === null)
    .map(i => ({ type: 'drop', column: i + 1 })) }),
  step(state, { column }) {
    if (column < 1 || column > 7) return illegal();
    let index = column - 1;
    while (index < 42 && state.board[index] !== null) index += 7;
    return connectStep(state, index, 7, 6, 4);
  },
  rules: () => 'Поле 7 столбцов и 6 рядов. RED ходит первым. Выбери неполный столбец 1–7. Фишка падает на нижнюю свободную клетку. Четыре подряд выигрывают, заполненное поле без линии — ничья.',
  events: (_before, after) => [{ type: 'drop', column: (after.last ?? 0) % 7 + 1, index: after.last }],
});

export function flips(board: Cell[], index: number, seat: Seat) {
  if (board[index] !== null) return [];
  const x = index % 8;
  const y = Math.floor(index / 8);
  return allDirections.flatMap(([dx, dy]) => {
    const line: number[] = [];
    for (let i = 1; inside(x + i * dx, y + i * dy, 8, 8); i++) {
      const next = index + i * (dx + 8 * dy);
      if (board[next] === null) break;
      if (board[next] === seat) return line;
      line.push(next);
    }
    return [];
  });
}

function reversiMoves(board: Cell[], turn: Seat) {
  return board.flatMap((value, i) => value === null && flips(board, i, turn).length ? [i] : []);
}

export const reversi = defineGame({
  id: 'reversi', title: 'Реверси', sides: ['Чёрные', 'Белые'], config: emptyConfig,
  action: z.strictObject({ type: z.literal('place'), cell: z.string().regex(/^[a-h][1-8]$/) }),
  create(players) {
    const state = createGrid(64, players);
    state.board[28] = state.board[35] = 0;
    state.board[27] = state.board[36] = 1;
    return state;
  },
  publicView: state => ({ ...gridView(state, 8, 8), legal: reversiMoves(state.board, state.turn).map(i => coordinate(i, 8).toLowerCase()) }),
  legal: state => ({ choices: reversiMoves(state.board, state.turn).map(i => ({ type: 'place', cell: coordinate(i, 8).toLowerCase() })) }),
  step(state, action) {
    const index = cellIndex(action.cell, 8);
    const changed = flips(state.board, index, state.turn);
    if (!changed.length) return illegal();
    const board = [...state.board];
    for (const i of [index, ...changed]) board[i] = state.turn;
    const opponent = other(state.turn);
    if (reversiMoves(board, opponent).length) return { ...state, board, last: index, turn: opponent, passed: undefined };
    if (reversiMoves(board, state.turn).length) return { ...state, board, last: index, passed: opponent };
    const delta = board.reduce<number>((sum, cell) => sum + (cell === null ? 0 : cell === 0 ? 1 : -1), 0);
    return { ...state, board, last: index, passed: undefined,
      result: delta === 0 ? draw('EQUAL_DISCS') : win(state.players[delta > 0 ? 0 : 1], 'DISC_COUNT') };
  },
  rules: () => 'Чёрные начинают. На поле a1–h8 поставь диск, замыкающий цепочку дисков соперника. Все замкнутые цепочки переворачиваются. Пропуск без доступных ходов автоматический. Когда оба не могут ходить, выигрывает большинство дисков.',
  events(before, after) {
    const events: unknown[] = gridEvents(before, after);
    if (after.result.status !== 'ongoing' && after.board.includes(null)) events.push({ type: 'PASS', seat: other(before.turn) }, { type: 'PASS', seat: before.turn });
    return events;
  },
});
