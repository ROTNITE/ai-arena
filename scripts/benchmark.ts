import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from '../apps/server/src/api.js';
import { openStore } from '../apps/server/src/db/store.js';
import { games } from '../packages/core/src/registry.js';
import { fairnessSchema, renderPrompt } from '../packages/protocol/src/index.js';

const directory = await mkdtemp(join(tmpdir(), 'arena-bench-'));
const start = performance.now();
const { app, arena } = createServer({ store: openStore(join(directory, 'arena.sqlite')) });
const startupMs = performance.now() - start;
const numbers: number[] = [];
function percent(values: number[], percentile: number) {
  return [...values].sort((a, b) => a - b)[Math.ceil(values.length * percentile) - 1];
}
try {
  const players = Array.from({ length: 32 }, (_, index) => arena.saveParticipant({ displayName: 'Bench ' + index, model: 'Fixture ' + index, provider: 'Bench' }));
  const entrants = players.map(player => player.id);
  const create = (format: string) => arena.startTournament(arena.createTournament({
    title: 'Benchmark', game: 'connect4', entrants, format, seed: 'bench-v1',
  }).id);
  const tournament = create('round_robin');
  create('round_robin');
  const bracket = create('single_elimination');
  const matches = tournament.rounds.flatMap(round => round.matches);
  for (const match of matches) {
    if (numbers.length >= 1000) break;
    arena.startMatch(match.id);
    for (const column of [4, 5, 4, 5, 4, 5, 4]) {
      if (numbers.length === 1000) break;
      const decision = arena.currentDecision(match.id)!;
      const begin = performance.now();
      const response = await app.inject({ method: 'POST', url: '/api/v1/decisions/' + decision.id + '/submit',
        payload: { clientRequestId: randomUUID(), expectedRevision: decision.revision,
          rawResponse: 'DECISION_ID: ' + decision.id + '\nACTION: ' + JSON.stringify({ type: 'drop', column }) } });
      if (response.statusCode !== 200) throw new Error('Unexpected move response ' + response.statusCode);
      numbers.push(performance.now() - begin);
    }
  }
  const startDashboard = performance.now();
  const dashboard = await app.inject('/api/v1/dashboard');
  if (dashboard.statusCode !== 200) throw new Error('Dashboard failed');
  const dashboardMs = performance.now() - startDashboard;
  const startBracket = performance.now();
  const bracketResponse = await app.inject('/api/v1/tournaments/' + bracket.id + '/bracket');
  if (bracketResponse.statusCode !== 200) throw new Error('Bracket failed');
  const bracketMs = performance.now() - startBracket;
  const promptMs: Record<string, number> = {};
  const fairness = fairnessSchema.parse({});
  for (const game of Object.values(games)) {
    const times = [];
    const state = game.createInitialState({ playerIds: ['A', 'B'], seed: 'bench', config: {} });
    const actor = state.players[state.turn];
    for (let iteration = 0; iteration < 100; iteration++) {
      const before = performance.now();
      renderPrompt({ matchId: 'match', gameId: 'game', decisionId: 'decision', turn: 1, revision: 0, ruleset: game.rulesetVersion,
        name: 'A', side: game.sides[state.turn], opponent: 'B', fairness, rules: game.formatPromptRules({}),
        view: game.getPlayerView(state, actor), legal: game.getLegalActions(state, actor), history: [] });
      times.push(performance.now() - before);
    }
    promptMs[game.id] = Number(percent(times, 0.95).toFixed(3));
  }
  console.log(JSON.stringify({ node: process.version, platform: process.platform, decisions: numbers.length,
    fixtureMatches: matches.length * 2 + bracket.rounds[0].matches.length, storeAndServerMs: startupMs, p95MoveMs: percent(numbers, 0.95),
    dashboardApiMs: dashboardMs, bracket32ApiMs: bracketMs, initialPromptP95Ms: promptMs,
    processRssMiB: process.memoryUsage.rss() / 1024 ** 2 }, null, 2));
} finally {
  await app.close();
  await rm(directory, { recursive: true, force: true });
}
