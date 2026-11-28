import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { expect, test } from 'vitest';
import { Arena } from '../../apps/server/src/services/arena.js';
import { openStore } from '../../apps/server/src/db/store.js';
import { createBackup, validateBackup } from '../../apps/server/src/jobs/backup.js';

test('catalog migration preserves legacy records and is idempotent across restarts and deletion', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'arena-catalog-'));
  const path = join(folder, 'arena.sqlite');
  const provider = randomUUID(), participant = randomUUID();
  let store = openStore(path, 1);
  try {
    const now = new Date().toISOString();
    const legacy = { displayName: 'My Sol', model: 'GPT-6.1 Sol', platform: 'ChatGPT', provider: 'OpenAI', notes: 'Keep this' };
    store.run('INSERT INTO providers VALUES (?,?,?)', provider, 'OpenAI', now);
    store.run('INSERT INTO participants VALUES (?,?,?,?,?,?)', participant, provider, JSON.stringify(legacy), 0, now, now);
    expect((await validateBackup(await createBackup(store))).manifest.schemaVersion).toBe(1);
    store.db.close();
    store = openStore(path);
    const arena = new Arena(store);
    expect(arena.seedCatalog()).toBe(34);
    expect(arena.participant(participant)).toMatchObject({ ...legacy, predefined: true });
    expect(arena.seedCatalog()).toBe(0);
    expect(arena.participants()).toHaveLength(35);
    const rows = arena.participants();
    expect(rows.filter(person => person.model === 'GPT-6 Luna')).toHaveLength(1);
    expect(rows.filter(person => person.model === 'GPT-6.1 Terra')).toHaveLength(1);
    expect(rows.filter(person => person.model === 'GLM-5.3-Flash')).toHaveLength(1);
    expect(rows.filter(person => person.model === 'K3')).toHaveLength(1);
    expect(rows.filter(person => person.model === 'Gemma 4 31B')).toHaveLength(1);
    expect(rows.filter(person => person.model === 'DeepSeek-V4.1-Flash')).toHaveLength(1);
    expect(rows.filter(person => person.model === 'GPT-5.6 Sol')).toHaveLength(1);
    expect(rows.filter(person => person.model === 'GPT-6.1 Sol')).toHaveLength(1);
    expect(rows.filter(person => person.model === 'GPT-6.1 Sol Max')).toHaveLength(0);
    expect(rows.filter(person => person.participantType === 'router')).toEqual([expect.objectContaining({ displayName: 'Max', model: '' })]);
    expect(rows.filter(person => person.participantType === 'dynamic')).toEqual([expect.objectContaining({ displayName: 'Быстрый', model: '' })]);
    expect(arena.saveParticipant({ ...legacy, displayName: 'Alias' }).id).toBe(participant);
    arena.saveParticipant({ displayName: 'Edited Sol', active: false }, participant);
    const removable = rows.find(person => person.model === 'gpt-oss 120B')!;
    arena.deleteParticipant(removable.id);
    store.db.close();
    store = openStore(path);
    const reopened = new Arena(store);
    expect(reopened.seedCatalog()).toBe(0);
    expect(reopened.participants()).toHaveLength(34);
    expect(reopened.participant(participant)).toMatchObject({ displayName: 'Edited Sol', active: false, notes: 'Keep this' });
  } finally {
    if (store.db.isOpen) store.db.close();
    await rm(folder, { recursive: true, force: true });
  }
});

test.each([2, 3, 4, 5, 7, 8, 16, 32])('only the selected %i participants appear in the bracket', count => {
  const store = openStore(':memory:');
  try {
    const arena = new Arena(store);
    expect(arena.seedCatalog()).toBe(35);
    const fixed = arena.participants().filter(person => person.participantType === 'fixed_model');
    const entrants = fixed.slice(0, count).map(person => person.id);
    const config = { title: 'Selection', game: 'chess', entrants, seeding: 'random', seed: 'known' };
    const preview = arena.preview(config);
    expect(arena.preview(config).rounds).toEqual(preview.rounds);
    const tour = arena.startTournament(arena.createTournament(config).id);
    expect(new Set(tour.players.map(person => person.id))).toEqual(new Set(entrants));
    const slots = tour.rounds[0].matches.flatMap(match => match.players);
    expect(slots.filter(slot => slot === null)).toHaveLength(2 ** Math.ceil(Math.log2(count)) - count);
    const byId = new Map(tour.players.map(person => [person.entrantId, person.id]));
    expect(slots.map(slot => slot && byId.get(slot))).toEqual(preview.rounds.flat(2));
  } finally { store.db.close(); }
});

test('legacy aliases retain their IDs, collapse in the catalogue and cannot both enter a new tournament', () => {
  const store = openStore(':memory:');
  try {
    const arena = new Arena(store);
    const first = arena.saveParticipant({ displayName: 'Example', model: 'example-2', platform: 'A' });
    const other = arena.saveParticipant({ displayName: 'Other', model: 'other' });
    const tournament = arena.createTournament({ title: 'History', game: 'chess', entrants: [first.id, other.id] });
    const duplicate = randomUUID();
    const now = new Date().toISOString();
    store.run('INSERT INTO participants SELECT ?,provider_id,?,0,?,? FROM participants WHERE id=?',
      duplicate, JSON.stringify({ displayName: 'Example Effort Max', model: 'example-2-max', platform: 'B' }), now, now, first.id);
    expect(arena.participant(duplicate)).toMatchObject({ id: duplicate, displayName: 'Example', model: 'example-2' });
    expect(arena.participants().map(row => row.id).sort()).toEqual([first.id, other.id].sort());
    expect(arena.saveParticipant({ displayName: 'Example Low', model: 'EXAMPLE 2 LOW', platform: 'C' }).id).toBe(first.id);
    expect(() => arena.createTournament({ title: 'Duplicate', game: 'chess', entrants: [first.id, duplicate] })).toThrow('только один раз');
    expect(arena.startTournament(tournament.id).players.some(row => row.id === first.id)).toBe(true);
    expect(() => arena.deleteParticipant(duplicate)).toThrow('зарегистрирована');
    expect(store.get<{ count: number }>('SELECT COUNT(*) AS count FROM participants')?.count).toBe(3);
  } finally { store.db.close(); }
});

test('registration validates and freezes Effort and guards experimental participants', () => {
  const store = openStore(':memory:');
  try {
    const arena = new Arena(store);
    arena.seedCatalog();
    const people = arena.participants();
    const sol = people.find(person => person.model === 'GPT-6.1 Sol')!;
    const glm = people.find(person => person.model === 'GLM-5.3')!;
    const router = people.find(person => person.participantType === 'router')!;
    const config = { title: 'Registration', game: 'chess', entrants: [sol.id, glm.id], fairness: { preset: 'STRICT' } };
    expect(() => arena.createTournament({ ...config, entrants: [sol.id, router.id] })).toThrow('явное разрешение');
    expect(() => arena.createTournament({ ...config, entrants: [sol.id, sol.id] })).toThrow();
    expect(() => arena.createTournament({ ...config, efforts: { [router.id]: { level: 'high' } } })).toThrow();
    expect(() => arena.createTournament({ ...config, efforts: { [sol.id]: { level: 'custom' } } })).toThrow();
    const first = arena.createTournament({ ...config, efforts: { [sol.id]: { level: 'max' } } });
    const second = arena.createTournament(config);
    expect(first.players.find(player => player.id === sol.id)?.effort).toEqual({ level: 'max' });
    expect(second.players.find(player => player.id === sol.id)?.effort).toEqual({ level: 'auto' });
    expect(() => arena.deleteParticipant(sol.id)).toThrow('зарегистрирован');
    arena.saveParticipant({ displayName: 'Renamed' }, sol.id);
    arena.prepareTournament(first.id);
    const roster = { entrants: [glm.id, sol.id], efforts: { [sol.id]: { level: 'custom', custom: 'Ultra' } }, allowExperimental: false, seeding: 'manual' };
    const edited = arena.updateRoster(first.id, roster);
    expect(edited.players.map(player => [player.id, player.seedRank])).toEqual([[glm.id, 1], [sol.id, 2]]);
    const active = arena.startTournament(first.id);
    expect(() => arena.updateRoster(first.id, roster)).toThrow('зафиксированы');
    const match = arena.startMatch(active.rounds[0].matches[0].id);
    expect(match.participants.find(person => person.id === sol.id)).toMatchObject({ displayName: sol.displayName, effort: { level: 'custom', custom: 'Ultra' } });
    const decision = arena.currentDecision(match.id)!;
    expect(match.participants.some(person => person.entrantId === decision.actor)).toBe(true);
    const finish = (matchId: string) => {
      const turn = arena.currentDecision(matchId)!;
      return arena.submit(turn.id, { clientRequestId: randomUUID(), expectedRevision: turn.revision,
        sourceConfirmed: true, chatUsed: 'Fixture chat', rawResponse: 'DECISION_ID: ' + turn.id + '\nACTION: {"type":"resign"}' });
    };
    expect(finish(match.id).accepted).toBe(true);
    const ratings = arena.rankings();
    expect(arena.preview({ ...config, seeding: 'rating' }).rounds[0][0][0]).toBe(ratings[0].id);
    const allowed = arena.startTournament(arena.createTournament({ ...config, entrants: [sol.id, router.id], allowExperimental: true }).id);
    const experimental = arena.startMatch(allowed.rounds[0].matches[0].id);
    expect(finish(experimental.id).accepted).toBe(true);
    expect(arena.rankings()).toEqual(ratings);
  } finally { store.db.close(); }
});

test('Desktop displays clean names and freezes the exact imported variant effort in new tournaments', () => {
  const store = openStore(':memory:');
  try {
    const arena = new Arena(store);
    const models = [
      { id: 'opaque-high-id', name: 'DeepSeek-v4.1-Flash-high' },
      { id: 'deepseek-v4.1-flash-max', name: 'DeepSeek-v4.1-Flash' },
      { id: 'model-with-xhigh', name: 'Muse Spark 1.3' },
      { id: 'mimo-v2.6-pro', name: 'MiMo-v2.6-Pro' },
      { id: 'max-router', name: 'Max', is_router: true },
    ];
    const result = arena.importDesktopModels(models);
    const [high, max, xhigh, unknown, router] = result.ids;
    expect(arena.participant(high)).toMatchObject({
      model: 'DeepSeek-V4.1-Flash', displayName: 'DeepSeek-V4.1-Flash', desktopEffort: { level: 'high' }, desktopModelId: models[0].id,
    });
    expect(arena.participant(max)).toMatchObject({
      model: 'DeepSeek-V4.1-Flash', displayName: 'DeepSeek-V4.1-Flash', desktopEffort: { level: 'max' }, desktopModelId: models[1].id,
    });
    expect(arena.participant(xhigh).desktopEffort).toEqual({ level: 'xhigh' });
    expect(arena.participant(unknown).desktopEffort).toBeUndefined();
    expect(arena.participant(unknown).displayName).toBe('MiMo-v2.6-Pro');
    expect(arena.participant(router)).toMatchObject({ displayName: 'Max', participantType: 'router' });
    expect(arena.participant(router).desktopEffort).toBeUndefined();
    expect(arena.importDesktopModels(models)).toMatchObject({ ids: result.ids, created: 0, updated: 0 });

    // Old persisted catalogue before this version, with an opaque transport ID.
    const data = JSON.parse(store.get<{ data: string }>('SELECT data FROM participants WHERE id=?', high)!.data);
    delete data.desktopEffort;
    data.model = data.displayName = models[0].name;
    store.run('UPDATE participants SET data=? WHERE id=?', JSON.stringify(data), high);
    const restarted = new Arena(store);
    expect(restarted.participant(high)).toMatchObject({ displayName: 'DeepSeek-V4.1-Flash', desktopEffort: { level: 'high' } });
    expect(() => restarted.saveParticipant({ desktopEffort: { level: 'low' } }, high)).toThrow('импортом Arena Desktop');
    const input = { title: 'Desktop Effort', game: 'chess', entrants: [high, max, unknown], efforts: { [high]: { level: 'auto' } } };
    expect(restarted.preview(input).config.efforts).toMatchObject({ [high]: { level: 'high' }, [max]: { level: 'max' } });
    const draft = restarted.createTournament(input);
    expect(draft.players.find(player => player.id === high)?.effort).toEqual({ level: 'high' });
    expect(draft.players.find(player => player.id === max)?.effort).toEqual({ level: 'max' });
    expect(draft.players.find(player => player.id === unknown)?.effort).toEqual({ level: 'auto' });
    expect(restarted.importDesktopModels(models)).toMatchObject({ ids: result.ids, created: 0, updated: 1 });
  } finally { store.db.close(); }
});
