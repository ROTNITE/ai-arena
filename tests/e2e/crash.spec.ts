import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, test } from '@playwright/test';

const url = 'http://127.0.0.1:4182';
async function terminate(process: ChildProcess) {
  if (process.exitCode !== null || process.signalCode !== null) return;
  const exit = once(process, 'exit');
  process.kill('SIGKILL');
  await exit;
}
test('forced Windows process exit keeps one committed move and the private deal', async ({ request }) => {
  const data = await mkdtemp(join(tmpdir(), 'arena-e2e-crash-'));
  let child: ChildProcess | undefined;
  async function start() {
    child = spawn(process.execPath, ['dist/server/apps/server/src/index.js'], {
      windowsHide: true, stdio: 'ignore', env: { ...process.env, AI_ARENA_PORT: '4182', AI_ARENA_DATA_DIR: data },
    });
    await expect.poll(async () => {
      try { return (await request.get(url + '/health')).ok(); } catch { return false; }
    }).toBe(true);
  }
  try {
    await start();
    const players: string[] = [];
    for (const name of ['A', 'B']) {
      const created = await request.post(url + '/api/v1/participants', { data: { displayName: name, provider: 'Fixture', model: name } });
      expect(created.status()).toBe(201);
      players.push((await created.json()).id);
    }
    const created = await request.post(url + '/api/v1/tournaments', { data: { title: 'Crash QA', game: 'durak', entrants: players,
      efforts: { [players[0]]: { level: 'high' } } } });
    const { id } = await created.json();
    const tour = await (await request.post(url + '/api/v1/tournaments/' + id + '/start')).json();
    const matchId = tour.rounds[0].matches[0].id;
    const path = url + '/api/v1/matches/' + matchId;
    const match = await (await request.post(path + '/start')).json();
    const decision = await (await request.get(path + '/current-decision')).json();
    const legal = JSON.parse(/\[LEGAL_ACTIONS\]\n(.+)\n\[\/LEGAL_ACTIONS\]/.exec(decision.packet.text)![1]);
    const data = { clientRequestId: crypto.randomUUID(), expectedRevision: decision.revision,
      rawResponse: 'DECISION_ID: ' + decision.id + '\nACTION: ' + JSON.stringify(legal.choices[0]), actor: decision.actor, matchId };
    const decisionPath = url + '/api/v1/decisions/' + decision.id + '/submit';
    const response = await request.post(decisionPath, { data });
    expect(response.ok()).toBe(true);
    const next = await (await request.get(path + '/current-decision')).json();
    const privateUrl = url + '/api/v1/gamesessions/' + match.session.id + '/operator';
    const judge = { headers: { 'X-Arena-Judge': 'confirmed' } };
    const before = await (await request.get(privateUrl, judge)).json();
    await terminate(child!);
    await start();
    const repeated = await request.post(decisionPath, { data });
    expect(await repeated.json()).toEqual(await response.json());
    const restored = await (await request.get(path)).json();
    expect(restored.session.revision).toBe(1);
    expect(restored.participants.find((person: { id: string }) => person.id === players[0]).effort).toEqual({ level: 'high' });
    expect((await (await request.get(path + '/current-decision')).json()).packet.text).toBe(next.packet.text);
    expect(await (await request.get(privateUrl, judge)).json()).toEqual(before);
  } finally {
    if (child) await terminate(child);
    await rm(data, { recursive: true, force: true });
  }
});
