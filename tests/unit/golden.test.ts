import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { games } from '../../packages/core/src/registry.js';
import { bracket, roundRobin, swiss } from '../../packages/core/src/tournament.js';
import type { GameId, GameResult, Pair } from '../../packages/core/src/game.js';

const data = JSON.parse(readFileSync(new URL('../fixtures/golden-v1.json', import.meta.url), 'utf8')) as {
  games: { game: GameId; seed: string; players: Pair<string>; actions: unknown[]; result: GameResult; stateHash: string }[];
  tournament: { seeds: string[]; singleElimination: unknown; roundRobin: unknown; swiss: unknown };
};
test.each(data.games)('$game $result.status reproducible from recorded actions', fixture => {
  const adapter = games[fixture.game];
  let state = adapter.createInitialState({ playerIds: fixture.players, seed: fixture.seed, config: {} });
  for (const action of fixture.actions) state = adapter.applyAction(state, state.players[state.turn], action);
  expect(state.result).toEqual(fixture.result);
  expect(createHash('sha256').update(JSON.stringify(adapter.serialize(state))).digest('hex')).toBe(fixture.stateHash);
});
test('golden tournament formats', () => {
  const fixture = data.tournament;
  expect(bracket(fixture.seeds)).toEqual(fixture.singleElimination);
  expect(roundRobin(fixture.seeds)).toEqual(fixture.roundRobin);
  expect(swiss(fixture.seeds, [], 4)).toEqual(fixture.swiss);
});
