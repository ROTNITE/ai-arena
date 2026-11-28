import { mkdirSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { games } from '../packages/core/src/registry.js';
import { random } from '../packages/core/src/random.js';
import { bracket, roundRobin, swiss } from '../packages/core/src/tournament.js';
import type { GameId } from '../packages/core/src/game.js';

const players: [string, string] = ['north', 'south'];
const fleet = [
  ['A1', 4], ['F1', 3], ['A3', 3], ['E3', 2], ['H3', 2], ['A5', 2], ['D5', 1], ['F5', 1], ['H5', 1], ['J5', 1],
].map(([start, length]) => ({ start, length, direction: 'H' }));
const chess = (moves: string[]) => moves.map(value => ({ type: 'move', from: value.slice(0, 2), to: value.slice(2, 4) }));
const scripted: Partial<Record<GameId, Record<string, unknown[]>>> = {
  chess: { win: chess(['f2f3','e7e5','g2g4','d8h4']), draw: chess(['g1f3','g8f6','f3g1','f6g8','g1f3','g8f6','f3g1','f6g8']) },
  connect4: { win: [1, 2, 1, 2, 1, 2, 1].map(column => ({ type: 'drop', column })) },
  tictactoe: {
    win: ['A1','B1','A2','B2','A3'].map(cell => ({ type: 'place', cell })),
    draw: ['A1','B2','C3','A3','C1','B1','B3','C2','A2'].map(cell => ({ type: 'place', cell })),
  },
  holdem: { win: [{ type: 'all_in' }, { type: 'call' }], draw: Array.from({ length: 50 }, () => ({ type: 'fold' })) },
};
const outputs = [];
// This script writes the immutable v1 fixture. Extension tests use dedicated assertions.
for (const game of ['chess','durak','holdem','connect4','draughts','reversi','battleship','tictactoe'] as const) {
  const adapter = games[game];
  const targets = game === 'battleship' ? ['win'] : ['win', 'draw'];
  for (const goal of targets) {
    let found = false;
    const actions = scripted[game]?.[goal];
    const maximum = actions ? 1 : 2_000;
    for (let sample = 0; sample < maximum && !found; sample++) {
      const seed = 'golden-' + game + '-' + goal + '-' + sample;
      const next = random(seed + '/actions');
      let state = adapter.createInitialState({ playerIds: players, seed, config: {} });
      const decisions: unknown[] = [];
      for (let revision = 0; state.result.status === 'ongoing' && revision < 1024; revision++) {
        const actor = state.players[state.turn];
        const legal = adapter.getLegalActions(state, actor).choices?.filter(action => (action as { type: string }).type !== 'resign');
        const action = actions?.[revision] ?? (actions ? undefined : legal ? legal[next() % legal.length] : { type: 'place_fleet', ships: fleet });
        if (!action) break;
        decisions.push(action);
        state = adapter.applyAction(state, actor, action);
      }
      if (state.result.status !== goal) continue;
      outputs.push({ game, seed, players, actions: decisions, result: state.result,
        stateHash: createHash('sha256').update(JSON.stringify(adapter.serialize(state))).digest('hex') });
      found = true;
    }
    if (!found) console.log('No ' + goal + ' fixture discovered for ' + game);
  }
}

const seeds = ['A', 'B', 'C', 'D', 'E', 'F', 'G'];
const file = new URL('../tests/fixtures/golden-v1.json', import.meta.url);
mkdirSync(new URL('.', file), { recursive: true });
writeFileSync(file, JSON.stringify({
  schema: 1, games: outputs, tournament: { seeds, singleElimination: bracket(seeds), roundRobin: roundRobin(seeds), swiss: swiss(seeds, [], 4) },
}, null, 2) + '\n', { flag: 'wx' });
console.log(outputs.map(row => row.game + ':' + row.result.status + ':' + row.actions.length).join(' '));
