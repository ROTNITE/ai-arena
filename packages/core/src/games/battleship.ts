import { z } from 'zod';
import { defineGame, emptyConfig, illegal, ongoing, other, win, type GameState, type Pair } from '../game.js';

const coordinate = z.string().regex(/^[A-J](?:10|[1-9])$/);
const shipSchema = z.strictObject({ start: coordinate, direction: z.enum(['H', 'V']), length: z.number().int().min(1).max(4) });
const lengths = [1, 1, 1, 1, 2, 2, 2, 3, 3, 4];
const names = Array.from({ length: 100 }, (_, i) => String.fromCharCode(65 + i % 10) + (Math.floor(i / 10) + 1));
type Shot = 'HIT' | 'MISS' | 'SUNK' | 'BLOCKED';
interface State extends GameState {
  fleets: Pair<number[][]>;
  shots: Pair<Record<number, Shot>>;
  last?: { cell: string; outcome: Shot; length?: number };
}
const adjacent = (a: number, b: number) => Math.abs(a % 10 - b % 10) <= 1 && Math.abs(Math.floor(a / 10) - Math.floor(b / 10)) <= 1;
function place(ships: z.infer<typeof shipSchema>[]) {
  if (ships.map(ship => ship.length).sort().join() !== lengths.join()) return illegal();
  const fleet: number[][] = [];
  for (const ship of ships) {
    const start = names.indexOf(ship.start);
    if ((ship.direction === 'H' ? start % 10 : Math.floor(start / 10)) + ship.length > 10) return illegal();
    const cells = Array.from({ length: ship.length }, (_, i) => start + i * (ship.direction === 'H' ? 1 : 10));
    if (fleet.some(existing => existing.some(i => cells.some(j => adjacent(i, j))))) return illegal();
    fleet.push(cells);
  }
  return fleet;
}
const hit = (shot?: Shot) => shot === 'HIT' || shot === 'SUNK';

export const battleship = defineGame({
  id: 'battleship', title: 'Морской бой', sides: ['Первый флот', 'Второй флот'], config: emptyConfig,
  action: z.discriminatedUnion('type', [
    z.strictObject({ type: z.literal('place_fleet'), ships: z.array(shipSchema).length(10) }),
    z.strictObject({ type: z.literal('fire'), cell: coordinate }),
  ]),
  create: (players): State => ({ players, result: ongoing, turn: 0, fleets: [[], []], shots: [{}, {}] }),
  publicView: state => ({ phase: state.fleets[1].length ? 'FIRE' : 'SETUP', ready: state.fleets.map(fleet => fleet.length > 0),
    radars: state.shots.map(shots => Object.fromEntries(Object.entries(shots).map(([i, shot]) => [names[Number(i)], shot]))),
    last: state.last, turn: state.turn }),
  privateView: (state, seat) => ({ fleet: state.fleets[seat].map(ship => ship.map(i => names[i])) }),
  legal: state => state.fleets[1].length
    ? { choices: names.flatMap((cell, i) => state.shots[state.turn][i] ? [] : [{ type: 'fire', cell }]) }
    : { bounds: { type: 'place_fleet', lengths, directions: ['H', 'V'], touching: false } },
  step(state, action) {
    const seat = state.turn;
    const opponent = other(seat);
    if (!state.fleets[1].length) {
      if (action.type !== 'place_fleet') return illegal();
      const fleets: Pair<number[][]> = [...state.fleets];
      fleets[seat] = place(action.ships);
      return { ...state, fleets, turn: opponent };
    }
    if (action.type !== 'fire') return illegal();
    const index = names.indexOf(action.cell);
    if (state.shots[seat][index]) return illegal();
    const shots: Pair<Record<number, Shot>> = [...state.shots];
    const radar = shots[seat] = { ...shots[seat] };
    const ship = state.fleets[opponent].find(cells => cells.includes(index));
    const sunk = ship?.every(i => i === index || hit(radar[i]));
    const outcome: Shot = sunk ? 'SUNK' : ship ? 'HIT' : 'MISS';
    radar[index] = outcome;
    if (sunk) {
      for (const i of ship!) radar[i] = 'SUNK';
      for (let i = 0; i < 100; i++) {
        if (!radar[i] && ship!.some(cell => adjacent(i, cell))) radar[i] = 'BLOCKED';
      }
    }
    return { ...state, shots, turn: ship ? seat : opponent, last: { cell: action.cell, outcome, ...(sunk ? { length: ship!.length } : {}) },
      result: Object.values(radar).filter(hit).length === 20 ? win(state.players[seat], 'FLEET_DESTROYED') : ongoing };
  },
  rules: () => 'Поле A1–J10. Сначала тайно размести 10 кораблей длиной 4,3,3,2,2,2,1,1,1,1. H вправо, V вниз. Корабли не соприкасаются, даже диагонально. Затем стреляй в необстрелянную доступную клетку. Попадание даёт ещё ход, промах передаёт ход. Потопление блокирует соседние клетки. Победа после уничтожения 20 палуб.',
  events: (before, after) => [before.fleets[1].length ? { type: 'fire', ...after.last } : { type: 'FLEET_READY', seat: before.turn }],
});
