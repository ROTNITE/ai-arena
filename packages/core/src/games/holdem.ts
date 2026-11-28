import { z } from 'zod';
import { defineGame, draw, emptyConfig, illegal, ongoing, other, win, type GameState, type Pair, type Seat } from '../game.js';
import { shuffle } from '../random.js';

const ranks = '23456789TJQKA';
const cards = Array.from(ranks).flatMap(rank => Array.from('CDHS', suit => rank + suit));
const streets = ['preflop', 'flop', 'turn', 'river'] as const;
type Street = typeof streets[number];
type PublicAction = Record<string, unknown>;
interface State extends GameState {
  stacks: Pair<number>;
  wagers: Pair<number>;
  pot: number;
  minRaise: number;
  acted: Pair<boolean>;
  button: Seat;
  street: Street;
  board: string[];
  deck: string[];
  holes: Pair<string[]>;
  hand: number;
  seed: string;
  awards: Pair<number>;
  handWins: Pair<number>;
  lastHand?: { hand: number; board: string[]; showdown?: Pair<string[]>; awards: Pair<number>; pot: number };
  events: PublicAction[];
}

const schema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('fold') }), z.strictObject({ type: z.literal('check') }),
  z.strictObject({ type: z.literal('call') }), z.strictObject({ type: z.literal('all_in') }),
  z.strictObject({ type: z.literal('bet_to'), amount: z.number().int().min(1) }),
  z.strictObject({ type: z.literal('raise_to'), amount: z.number().int().min(1) }),
]);
type Action = z.infer<typeof schema>;
const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);

function five(cards: string[]): number {
  const values = cards.map(card => ranks.indexOf(card[0]) + 2).sort((a, b) => b - a);
  const unique = [...new Set(values)];
  const straight = unique.length === 5
    ? unique[0] - unique[4] === 4 ? unique[0] : unique.join() === '14,5,4,3,2' ? 5 : 0 : 0;
  const flush = cards.every(card => card[1] === cards[0][1]);
  const groups = unique.map(rank => ({ rank, count: values.filter(value => value === rank).length }))
    .sort((a, b) => b.count - a.count || b.rank - a.rank);
  const category = flush && straight ? 8 : groups[0].count === 4 ? 7 : groups[0].count === 3 && groups[1].count === 2 ? 6
    : flush ? 5 : straight ? 4 : groups[0].count === 3 ? 3 : groups[0].count === 2 && groups[1].count === 2 ? 2
    : groups[0].count === 2 ? 1 : 0;
  const kickers = straight && (category === 4 || category === 8) ? [straight] : groups.map(group => group.rank);
  return [category, ...kickers, ...Array<number>(5 - kickers.length).fill(0)].reduce((score, value) => score * 15 + value, 0);
}
export function bestHand(cards: string[]): number {
  let best = 0;
  for (let i = 0; i < cards.length - 1; i++) {
    for (let j = i + 1; j < cards.length; j++) best = Math.max(best, five(cards.filter((_card, index) => index !== i && index !== j)));
  }
  return best;
}

function startHand(state: State): State {
  const deck = shuffle(cards, state.seed + '/' + state.hand);
  const button = state.button;
  const bb = other(button);
  const holes: Pair<string[]> = [[], []];
  for (let i = 0; i < 2; i++) {
    holes[button].push(deck.shift()!);
    holes[bb].push(deck.shift()!);
  }
  const stacks: Pair<number> = [...state.stacks];
  const wagers: Pair<number> = [0, 0];
  wagers[button] = Math.min(stacks[button], 10);
  wagers[bb] = Math.min(stacks[bb], 20);
  stacks[button] -= wagers[button];
  stacks[bb] -= wagers[bb];
  const next: State = { ...state, turn: button, stacks, wagers, pot: 0, minRaise: 20, acted: [false, false],
    street: 'preflop', board: [], deck, holes };
  if (!stacks[button] || (!stacks[bb] && wagers[button] >= wagers[bb])) return settle(next);
  return next;
}

function sweep(state: State): State {
  const stacks: Pair<number> = [...state.stacks];
  const matched = Math.min(...state.wagers);
  for (const seat of [0, 1] as const) stacks[seat] += state.wagers[seat] - matched;
  return { ...state, stacks, pot: state.pot + 2 * matched, wagers: [0, 0] };
}
function reveal(state: State, street: Street): State {
  const length = street === 'flop' ? 3 : 1;
  return { ...state, street, board: [...state.board, ...state.deck.slice(1, 1 + length)], deck: state.deck.slice(1 + length),
    events: [...state.events, { type: 'REVEAL', street, cards: state.deck.slice(1, 1 + length) }] };
}
function settle(input: State, foldWinner?: Seat): State {
  let state = sweep(input);
  if (foldWinner === undefined) {
    for (const street of streets.slice(streets.indexOf(state.street) + 1)) state = reveal(state, street);
  }
  const scores = state.holes.map(hand => foldWinner === undefined ? bestHand([...hand, ...state.board]) : 0);
  const winner = foldWinner ?? (scores[0] === scores[1] ? undefined : scores[0] > scores[1] ? 0 : 1);
  const awards: Pair<number> = [0, 0];
  if (winner === undefined) {
    awards[0] = awards[1] = Math.floor(state.pot / 2);
    awards[other(state.button)] += state.pot % 2;
  } else awards[winner] = state.pot;
  const stacks: Pair<number> = [state.stacks[0] + awards[0], state.stacks[1] + awards[1]];
  const handWins: Pair<number> = [...state.handWins];
  if (winner !== undefined) handWins[winner]++;
  const lastHand = { hand: state.hand, board: state.board, awards, pot: state.pot,
    ...(foldWinner === undefined ? { showdown: state.holes } : {}) };
  const finished = !stacks[0] || !stacks[1] || state.hand >= 50 ||
    (state.hand >= 40 && state.hand % 2 === 0 && stacks[0] !== stacks[1]);
  const next: State = { ...state, stacks, handWins, awards, pot: 0, lastHand,
    events: [...state.events, { type: 'AWARD', ...lastHand }] };
  if (finished) return { ...next, result: stacks[0] === stacks[1] ? draw('EQUAL_STACKS')
    : win(state.players[stacks[0] > stacks[1] ? 0 : 1], !stacks[0] || !stacks[1] ? 'BUST' : 'STACK_LEAD') };
  return startHand({ ...next, button: other(state.button), hand: state.hand + 1 });
}

function limits(state: State) {
  const seat = state.turn;
  const opponent = other(seat);
  const current = state.wagers[seat];
  const top = state.wagers[opponent];
  const due = Math.max(0, top - current);
  const total = state.stacks[seat] + current;
  const min = top ? top + state.minRaise : 20;
  const canRaise = !state.acted[seat] && state.stacks[opponent] > 0 && total > top;
  return { current, due, total, min, canRaise, top };
}

export const holdem = defineGame({
  id: 'holdem', title: "Texas Hold’em", sides: ['Место A', 'Место B'], config: emptyConfig, action: schema,
  create(players, seed): State {
    const button: Seat = shuffle<Seat>([0, 1], seed + '/button')[0];
    return startHand({ players, turn: button, button, result: ongoing, seed, stacks: [2000, 2000], wagers: [0, 0],
      pot: 0, minRaise: 20, acted: [false, false], street: 'preflop', board: [], deck: [], holes: [[], []],
      hand: 1, awards: [0, 0], handWins: [0, 0], events: [] });
  },
  publicView: state => ({ hand: state.hand, turn: state.turn, button: state.button, street: state.street,
    board: [...state.board], stacks: [...state.stacks], wagers: [...state.wagers], pot: state.pot + sum(state.wagers),
    handWins: [...state.handWins], lastHand: structuredClone(state.lastHand) }),
  privateView: (state, seat) => ({ hand: [...state.holes[seat]] }),
  legal(state) {
    const { due, total, min, canRaise, top } = limits(state);
    const choices: Action[] = [{ type: 'fold' }, { type: due ? 'call' : 'check' }];
    if (canRaise || (due && total <= top)) choices.push({ type: 'all_in' });
    return { choices, bounds: canRaise && total >= min
      ? { [top ? 'raise_to' : 'bet_to']: { min_total: min, max_total: total } } : {} };
  },
  step(state, action) {
    const seat = state.turn;
    const opponent = other(seat);
    const { current, due, total, min, canRaise, top } = limits(state);
    const event = { ...action, seat, street: state.street, hand: state.hand };
    const next: State = { ...state, events: [event], stacks: [...state.stacks], wagers: [...state.wagers], acted: [...state.acted] };
    if (action.type === 'fold') return settle(next, opponent);
    let target = current;
    if (action.type === 'check') {
      if (due) return illegal();
    } else if (action.type === 'call') {
      if (!due) return illegal();
      target = Math.min(top, total);
    } else if (action.type === 'all_in') {
      if (!canRaise && !(due && total <= top)) return illegal();
      target = total;
    } else {
      if (!canRaise || action.amount < min || action.amount > total || action.type !== (top ? 'raise_to' : 'bet_to')) return illegal();
      target = action.amount;
    }
    next.stacks[seat] -= target - current;
    next.wagers[seat] = target;
    next.acted[seat] = true;
    if (target > top && target - top >= next.minRaise) {
      next.minRaise = target - top;
      next.acted[opponent] = false;
    }
    const equal = target === top;
    const opponentMustRespond = next.stacks[opponent] > 0 && target > top;
    const allIn = !next.stacks[seat] || !next.stacks[opponent];
    if (allIn && !opponentMustRespond) return settle(next);
    if (equal && next.acted.every(Boolean)) {
      if (next.street === 'river') return settle(next);
      return reveal({ ...sweep(next), turn: other(next.button), acted: [false, false], minRaise: 20 },
        streets[streets.indexOf(next.street) + 1]);
    }
    return { ...next, turn: opponent };
  },
  rules: () => 'Heads-up No-Limit, стеки 2000, SB/BB 10/20. Button = SB и ходит первым preflop, BB первым далее. Сумма bet_to/raise_to — общий вклад на текущей улице. Минимальное повышение равно предыдущему полному повышению; короткий all-in не переоткрывает торговлю. Непокрытая ставка возвращается. На вскрытии лучшая пятёрка из семи, нечётная фишка BB. Матч до обнуления стека или 40 раздач; при равенстве дополнительные пары до 50.',
  events: (_before, after) => structuredClone(after.events),
});
