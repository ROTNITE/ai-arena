import { z } from 'zod';
import { defineGame, draw, emptyConfig, illegal, ongoing, other, win, type GameState, type Pair, type Seat } from '../game.js';
import { shuffle } from '../random.js';

export const suits = 'CDHS';
export const ranks = '6789TJQKA';
const card = z.string().regex(/^[6-9TJQKA][CDHS]$/);
type Phase = 'LEAD_ATTACK' | 'DEFEND' | 'THROW_IN';
type Exchange = { attack: string; defense?: string };
interface State extends GameState {
  deck: string[];
  hands: Pair<string[]>;
  discard: string[];
  trumpCard: string;
  table: Exchange[];
  attacker: Seat;
  phase: Phase;
  taking: boolean;
  limit: number;
  round: number;
  event?: Record<string, unknown>;
}
const beats = (attack: string, defense: string, trump: string) =>
  defense[1] === attack[1] ? ranks.indexOf(defense[0]) > ranks.indexOf(attack[0]) : defense[1] === trump && attack[1] !== trump;
const faceUp = (table: Exchange[]) => table.flatMap(({ attack, defense }) => defense ? [attack, defense] : [attack]);

const schema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('attack'), card }),
  z.strictObject({ type: z.literal('defend'), attackCard: card, defenseCard: card }),
  z.strictObject({ type: z.literal('throw_in'), card }),
  z.strictObject({ type: z.literal('take') }), z.strictObject({ type: z.literal('end_attack') }),
]);
function choices(state: State): z.infer<typeof schema>[] {
  const hand = state.hands[state.turn];
  if (state.phase === 'LEAD_ATTACK') return hand.map(card => ({ type: 'attack', card }));
  if (state.phase === 'DEFEND') {
    return [{ type: 'take' }, ...state.table.filter(pair => !pair.defense).flatMap(({ attack }) =>
      hand.filter(card => beats(attack, card, state.trumpCard[1])).map(defenseCard => ({ type: 'defend' as const, attackCard: attack, defenseCard })))];
  }
  const tableRanks = new Set(faceUp(state.table).map(card => card[0]));
  return [{ type: 'end_attack' }, ...hand.filter(card => state.table.length < state.limit && tableRanks.has(card[0]))
    .map(card => ({ type: 'throw_in' as const, card }))];
}
function resolve(state: State): State {
  const defender = other(state.attacker);
  const cards = faceUp(state.table);
  const discard = state.taking ? state.discard : [...state.discard, ...cards];
  const hands: Pair<string[]> = [[...state.hands[0]], [...state.hands[1]]];
  if (state.taking) hands[defender].push(...cards);
  const deck = [...state.deck];
  for (const seat of [state.attacker, defender]) {
    hands[seat].push(...deck.splice(0, Math.max(0, 6 - hands[seat].length)));
  }
  const attacker = state.taking ? state.attacker : defender;
  let result = ongoing;
  if (!deck.length && (!hands[0].length || !hands[1].length)) {
    result = hands[0].length === hands[1].length ? draw('BOTH_EMPTY') : win(state.players[hands[0].length ? 1 : 0], 'EMPTY_HAND');
  } else if (state.round >= 200) result = draw('HOUSE_ROUND_LIMIT');
  return { ...state, hands, deck, discard, result, attacker, turn: attacker, round: state.round + 1,
    table: [], phase: 'LEAD_ATTACK', limit: Math.min(6, hands[other(attacker)].length), taking: false,
    event: { type: state.taking ? 'ROUND_TAKE' : 'ROUND_DISCARD', cards } };
}

export const durak = defineGame({
  id: 'durak', title: 'Подкидной дурак', sides: ['Атакующий', 'Защитник'], config: emptyConfig, action: schema,
  create(players, seed): State {
    const cards = shuffle(Array.from(ranks).flatMap(rank => Array.from(suits, suit => rank + suit)), seed);
    const hands: Pair<string[]> = [cards.slice(0, 6), cards.slice(6, 12)];
    return { players, turn: 0, attacker: 0, hands, deck: cards.slice(12), discard: [], trumpCard: cards.at(-1)!,
      table: [], phase: 'LEAD_ATTACK', taking: false, limit: 6, round: 1, result: ongoing };
  },
  publicView: state => ({ phase: state.phase, turn: state.turn, attacker: state.attacker, table: structuredClone(state.table),
    round: state.round, handSizes: state.hands.map(hand => hand.length), deckSize: state.deck.length,
    trumpSuit: state.trumpCard[1], trumpCard: state.deck.length ? state.trumpCard : undefined, discard: [...state.discard] }),
  privateView: (state, seat) => ({ hand: [...state.hands[seat]] }),
  legal: state => ({ choices: choices(state) }),
  step(state, action): State {
    if (!choices(state).some(choice => Object.entries(choice).every(([key, value]) => Object.entries(action).some(([k, v]) => k === key && v === value)))) return illegal();
    if (action.type === 'end_attack') return resolve(state);
    if (action.type === 'take') return { ...state, phase: 'THROW_IN', taking: true, turn: state.attacker, event: action };
    const hands: Pair<string[]> = [...state.hands];
    const card = action.type === 'defend' ? action.defenseCard : action.card;
    hands[state.turn] = hands[state.turn].filter(owned => owned !== card);
    if (action.type === 'defend') {
      const table = state.table.map(pair => pair.attack === action.attackCard ? { ...pair, defense: card } : pair);
      return { ...state, hands, table, phase: 'THROW_IN', turn: state.attacker, event: action };
    }
    const table = [...state.table, { attack: card }];
    return { ...state, hands, table, phase: state.taking ? 'THROW_IN' : 'DEFEND',
      turn: state.taking ? state.attacker : other(state.attacker), event: action };
  },
  rules: () => 'Подкидной дурак для двоих. Колода 36, масти C/D/H/S, ранги 6789TJQKA. Защита: старшая той же масти либо козырь на некозырную. Подкидывай только ранг со стола, максимум шесть атакующих карт и не больше руки защитника на начало кона. После взятия можно подкинуть и закончить. Атакующий добирает первым до шести, затем защитник. При взятии роли сохраняются, после отбоя меняются. После исчерпания колоды выиграет игрок без карт.',
  events: (_before, after) => after.event ? [after.event] : [],
});
