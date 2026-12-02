import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, test } from 'vitest';
import { createServer } from '../../apps/server/src/api.js';
import { Arena } from '../../apps/server/src/services/arena.js';
import { openStore } from '../../apps/server/src/db/store.js';
import { games, gameIds } from '../../packages/core/src/registry.js';
import { extendedSmokeAction } from '../fixtures/extended-actions.js';
import { random } from '../../packages/core/src/random.js';

function setup(arena: Arena, count = 2, format = 'single_elimination', game = 'chess') {
  const players = Array.from({ length: count }, (_, index) => arena.saveParticipant({ displayName: 'Model ' + (index + 1), model: 'Fixture ' + index, provider: 'Local' }));
  const draft = arena.createTournament({ title: 'QA', game, entrants: players.map(player => player.id), format, seed: 'integration-v1' });
  return { players, tour: arena.startTournament(draft.id) };
}
const submit = (arena: Arena, match: string, raw: string) => {
  const d = arena.currentDecision(match)!;
  return arena.submit(d.id, { clientRequestId: randomUUID(), expectedRevision: d.revision, actor: d.actor, matchId: match,
    rawResponse: 'DECISION_ID: ' + d.id + '\n' + raw, sourceConfirmed: true, chatUsed: 'Fixture chat' });
};
test('deleting a tournament removes dependent data and recomputes Elo from surviving matches', async () => {
  const store = openStore(':memory:');
  const { arena, app } = createServer({ store });
  try {
    const players = ['A', 'B', 'C'].map(name => arena.saveParticipant({ displayName: name, model: name }));
    const play = (a: number, b: number) => {
      const tour = arena.startTournament(arena.createTournament({ title: 'QA deletion', game: 'chess',
        entrants: [players[a].id, players[b].id] }).id);
      const match = arena.startMatch(tour.rounds[0].matches[0].id);
      expect(submit(arena, match.id, 'ACTION: {"type":"resign"}').accepted).toBe(true);
      return { tour, match };
    };
    const removed = play(0, 1);
    const kept = play(0, 2);
    const path = '/api/v1/tournaments/' + removed.tour.id;
    expect((await app.inject({ method: 'DELETE', url: path, payload: { confirmation: kept.tour.id } })).statusCode).toBe(422);
    expect((await app.inject({ method: 'DELETE', url: path, payload: { confirmation: removed.tour.id } })).statusCode).toBe(200);
    expect((await app.inject(path)).statusCode).toBe(404);
    expect((await app.inject('/api/v1/matches/' + removed.match.id)).statusCode).toBe(404);
    expect((await app.inject('/api/v1/replays/' + removed.match.session!.id)).statusCode).toBe(404);
    expect((await app.inject('/api/v1/matches/' + kept.match.id)).statusCode).toBe(200);
    expect(arena.rankings().map(row => row.elo)).toEqual([1516, 1484]);
    expect(arena.rankings().every(row => row.matches === 1)).toBe(true);
    expect(arena.participants()).toHaveLength(3);
    expect(store.db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  } finally { await app.close(); }
});
test('participants, snapshots, idempotent HTTP response, correction, restart and Elo', async () => {
  const path = join(mkdtempSync(join(tmpdir(), 'arena-int-')), 'arena.sqlite');
  let server = createServer({ store: openStore(path) });
  const { tour, players } = setup(server.arena);
  const { id } = tour.rounds[0].matches[0];
  const match = server.arena.startMatch(id);
  server.arena.saveParticipant({ displayName: 'Edited' }, players[0].id);
  expect(server.arena.match(id).participants.map(p => p.displayName).sort()).toEqual(['Model 1','Model 2']);
  const decision = server.arena.currentDecision(id)!;
  const request = { clientRequestId: randomUUID(),
    rawResponse: 'DECISION_ID: ' + decision.id + '\nACTION: {"type":"move","from":"e2","to":"e4"}\nSAY: Hello', expectedRevision: 0 };
  const send = () => server.app.inject({ method: 'POST', url: '/api/v1/decisions/' + decision.id + '/submit', payload: request });
  const replies = await Promise.all([send(), send()]);
  expect(replies.map(reply => reply.statusCode)).toEqual([200, 200]);
  expect(server.arena.match(id).session?.revision).toBe(1);
  expect(server.arena.currentDecision(id)?.packet.text).not.toContain('Hello');
  expect(server.arena.replay(match.session!.id).events[0].say).toBe('Hello');
  await server.app.close();
  server = createServer({ store: openStore(path) });
  try {
    expect(server.arena.match(id).session?.id).toBe(match.session?.id);
    expect(server.arena.match(id).session?.revision).toBe(1);
    expect(submit(server.arena, id, 'ACTION: {"type":"move","from":"e7","to":"e3"}')).toMatchObject({ code: 'ILLEGAL_ACTION', remaining: 1 });
    expect(server.arena.currentDecision(id)?.correction).toContain('ILLEGAL_ACTION');
    expect(server.arena.match(id).session?.revision).toBe(1);
    server.arena.matchStatus(id, false);
    expect(() => submit(server.arena, id, 'broken')).toThrow('приостановлен');
    server.arena.matchStatus(id, true);
    expect(submit(server.arena, id, 'broken')).toMatchObject({ code: 'FORMAT_ERROR', remaining: 0 });
    expect(server.arena.match(id).status).toBe('FORFEITED');
    expect(server.arena.tournament(tour.id).status).toBe('COMPLETED');
    expect(server.arena.rankings().map(row => row.elo)).toEqual([1516, 1484]);
    expect(server.arena.replay(match.session!.id).events).toHaveLength(2);
  } finally { await server.app.close(); }
});
test.each([['single_elimination', 5, 4], ['round_robin', 5, 10], ['swiss', 7, 12], ['swiss', 8, 16]] as const)
  ('completes %s with %s entrants', (format, count, actualMatches) => {
    const store = openStore(':memory:');
    try {
      const arena = new Arena(store);
      const { tour } = setup(arena, count, format);
      for (let round = 0; round < 8; round++) {
        const current = arena.tournament(tour.id);
        if (current.status === 'COMPLETED') break;
        const scheduled = current.rounds.flatMap(row => row.matches).filter(match => match.status === 'SCHEDULED');
        expect(scheduled.length).toBeGreaterThan(0);
        for (const match of scheduled) {
          arena.startMatch(match.id);
          expect(submit(arena, match.id, 'ACTION: {"type":"resign"}').accepted).toBe(true);
        }
      }
      const final = arena.tournament(tour.id);
      expect(final.status).toBe('COMPLETED');
      expect(final.rounds.flatMap(round => round.matches).filter(match => match.status === 'COMPLETED')).toHaveLength(actualMatches);
      expect(arena.rankings().reduce((sum, row) => sum + row.matches, 0)).toBe(actualMatches * 2);
    } finally { store.db.close(); }
  });
test.each(['durak', 'holdem', 'battleship'])('public API and prompt hide %s secrets', async game => {
  const { app, arena } = createServer({ store: openStore(':memory:') });
  try {
    const { tour } = setup(arena, 2, 'single_elimination', game);
    const match = arena.startMatch(tour.rounds[0].matches[0].id);
    const decision = arena.currentDecision(match.id)!;
    expect((await app.inject('/api/v1/gamesessions/' + match.session!.id + '/operator')).statusCode).toBe(403);
    const state = arena.operator(match.session!.id).state as unknown as { deck?: string[]; hands?: string[][]; holes?: string[][] };
    const snapshot = JSON.stringify(arena.replay(match.session!.id));
    const opponent = state.hands?.[1] ?? state.holes?.[1 - (state as unknown as { turn: number }).turn] ?? [];
    for (const card of opponent) {
      if (!state.deck?.includes(card)) expect(snapshot).not.toContain('"' + card + '"');
      expect(decision.packet.text).not.toContain('"' + card + '"');
    }
    expect(decision.packet.text).not.toMatch(/"deck"|"fleets"|"holes"|"seed"/);
    expect(snapshot).not.toMatch(/"deck"|"fleets"|"holes"|"seed"/);
    expect((await app.inject({ url: '/api/v1/participants', headers: { host: 'evil.test' } })).statusCode).toBe(403);
  } finally { await app.close(); }
});
test('a correction appends to the chain, invalidates the issued decision and prevents correction after copying', () => {
  const store = openStore(':memory:');
  try {
    const arena = new Arena(store);
    const { tour } = setup(arena);
    const id = tour.rounds[0].matches[0].id;
    const match = arena.startMatch(id);
    const old = arena.currentDecision(id)!;
    submit(arena, id, 'ACTION: {"type":"move","from":"e2","to":"e4"}\nSAY: Superseded');
    const stale = arena.currentDecision(id)!;
    expect(arena.correct(id, 'Operator pasted a different chat answer')).toEqual({ corrected: true, incident: false });
    const newDecision = arena.currentDecision(id)!;
    expect(newDecision).toMatchObject({ revision: 2, actor: old.actor });
    expect(newDecision.packet.text).not.toContain('Superseded');
    expect(arena.match(id).session?.board.lastMove).toBeUndefined();
    expect(arena.events(match.session!.id)).toHaveLength(2);
    expect(() => arena.submit(stale.id, { clientRequestId: randomUUID(), expectedRevision: stale.revision, rawResponse: 'ACTION: {"type":"resign"}' }))
      .toThrow('Решение устарело');
    submit(arena, id, 'ACTION: {"type":"move","from":"d2","to":"d4"}');
    arena.copyMark(arena.currentDecision(id)!.id);
    expect(arena.correct(id, 'Second paste issue')).toEqual({ corrected: false, incident: true });
    expect(arena.match(id).status).toBe('PAUSED');
    expect(arena.match(id).session?.board.lastMove).toMatchObject({ to: 'd4' });
    expect(arena.auditGame(match.session!.id).chain).toHaveLength(3);
  } finally { store.db.close(); }
});
test('manual timer binds elapsed time to a decision and preserves pause semantics', () => {
  const store = openStore(':memory:');
  try {
    const arena = new Arena(store);
    const people = [1, 2].map(index => arena.saveParticipant({ displayName: 'Model ' + index, provider: 'QA', model: 'Model ' + index }));
    const draft = arena.createTournament({ title: 'Timed', game: 'chess', entrants: people.map(person => person.id),
      fairness: { preset: 'BLITZ', timingMode: 'ON', seconds: 180 } });
    const tour = arena.startTournament(draft.id);
    const id = tour.rounds[0].matches[0].id;
    arena.startMatch(id);
    expect(() => submit(arena, id, 'ACTION: {"type":"resign"}')).toThrow('отметьте получение');
    expect(arena.timer(id, 'start')?.timing?.state).toBe('running');
    arena.matchStatus(id, false);
    expect(arena.currentDecision(id)?.timing?.state).toBe('interrupted');
    arena.matchStatus(id, true);
    arena.timer(id, 'start');
    expect(arena.timer(id, 'received')?.timing).toMatchObject({ state: 'received', seconds: 180 });
    expect(submit(arena, id, 'ACTION: {"type":"resign"}').accepted).toBe(true);
  } finally { store.db.close(); }
});
test('drawn elimination series advances by seed after ten paired tie-break games without Elo gain', () => {
  const store = openStore(':memory:');
  try {
    const arena = new Arena(store);
    const people = [1, 2].map(index => arena.saveParticipant({ displayName: 'Model ' + index, provider: 'QA', model: 'Model ' + index }));
    const draft = arena.createTournament({ title: 'Tie', game: 'chess', entrants: people.map(person => person.id), gameConfig: { agreedDraw: true } });
    const tour = arena.startTournament(draft.id);
    const id = tour.rounds[0].matches[0].id;
    let lastSeat: string | undefined;
    for (let index = 0; index < 11; index++) {
      const match = arena.startMatch(id);
      const seat = match.session?.seats[0];
      expect(seat).not.toBe(lastSeat);
      lastSeat = seat;
      expect(submit(arena, id, 'ACTION: {"type":"offer_draw"}').accepted).toBe(true);
      expect(submit(arena, id, 'ACTION: {"type":"accept_draw"}').accepted).toBe(true);
    }
    expect(arena.match(id).result).toMatchObject({ method: 'seed_tiebreak', winnerId: tour.players[0].entrantId });
    expect(arena.rankings().map(row => row.elo)).toEqual([1500, 1500]);
  } finally { store.db.close(); }
});
test('ready freezes participants, recovery replaces the decision and aborted games do not count', () => {
  const store = openStore(':memory:');
  try {
    const arena = new Arena(store);
    const people = [1, 2].map(index => arena.saveParticipant({ displayName: 'Model ' + index, provider: 'QA', model: 'Model ' + index }));
    const draft = arena.createTournament({ title: 'Recovery', game: 'chess', entrants: people.map(person => person.id),
      fairness: { contextMode: 'PERSISTENT_CHAT' } });
    const ready = arena.prepareTournament(draft.id);
    expect(ready.status).toBe('READY');
    const id = ready.rounds[0].matches[0].id;
    expect(() => arena.startMatch(id)).toThrow('Нельзя начать');
    arena.saveParticipant({ displayName: 'Changed' }, people[0].id);
    expect(arena.startTournament(draft.id).players[0].displayName).toBe('Model 1');
    const started = arena.startMatch(id);
    const original = arena.currentDecision(id)!;
    const switched = arena.switchContext(id)!;
    expect(switched.contextMode).toBe('RESUME_SNAPSHOT');
    expect(switched.revision).toBe(original.revision);
    expect(switched.id).not.toBe(original.id);
    expect(switched.packet.viewHash).toBe(original.packet.viewHash);
    expect(switched.packet.text).toContain('CONTEXT_MODE: RESUME_SNAPSHOT');
    expect(() => arena.copyMark(original.id)).toThrow('Пакет устарел');
    expect(arena.abortMatch(id, 'Fixture interruption').status).toBe('ABORTED');
    expect(arena.rankings()).toEqual([]);
    const replacement = arena.startMatch(id);
    expect(replacement.session?.id).not.toBe(started.session?.id);
    expect(replacement.session?.seats).toEqual(started.session?.seats);
    expect(submit(arena, id, 'ACTION: {"type":"resign"}').accepted).toBe(true);
    expect(arena.match(id).score.reduce((total, value) => total + value, 0)).toBe(1);
    expect(arena.rankings().every(row => row.games === 1 && row.mode.includes('RESUME_SNAPSHOT'))).toBe(true);
  } finally { store.db.close(); }
});
test('damaged current state is quarantined while a valid previous board remains readable', () => {
  const store = openStore(':memory:');
  try {
    const arena = new Arena(store);
    const { tour } = setup(arena);
    const id = tour.rounds[0].matches[0].id;
    const session = arena.startMatch(id).session!.id;
    submit(arena, id, 'ACTION: {"type":"move","from":"e2","to":"e4"}');
    store.run("UPDATE game_sessions SET state='invalid' WHERE id=?", session);
    const restarted = new Arena(store);
    expect(restarted.match(id).session).toMatchObject({ status: 'QUARANTINED', board: { lastMove: { to: 'e4' } } });
    expect(restarted.currentDecision(id)).toBeNull();
    expect(() => restarted.matchStatus(id, true)).toThrow('Этот переход недоступен');
  } finally { store.db.close(); }
});
test('v1.2 checks decision echo before action, retains retry budget and audits official source confirmation', async () => {
  const { app, arena } = createServer({ store: openStore(':memory:') });
  try {
    const people = [1, 2].map(index => arena.saveParticipant({ displayName: 'Model ' + index, provider: 'QA', model: 'Fixture ' + index,
      chatUrl: 'https://example.test/chats/' + index }));
    const start = () => {
      const tour = arena.startTournament(arena.createTournament({ title: 'Official', game: 'chess',
        entrants: people.map(person => person.id), fairness: { preset: 'STRICT' } }).id);
      const matchId = tour.rounds[0].matches[0].id;
      const match = arena.startMatch(matchId);
      return { matchId, session: match.session!.id, decision: arena.currentDecision(matchId)! };
    };
    const first = start();
    const other = start();
    const configuredChat = first.decision.configuredChat;
    const send = (decision: typeof first.decision, rawResponse: string, sourceConfirmed = true) =>
      app.inject({ method: 'POST', url: '/api/v1/decisions/' + decision.id + '/submit', payload: {
        clientRequestId: randomUUID(), expectedRevision: decision.revision, rawResponse, sourceConfirmed, chatUsed: configuredChat,
      } });
    const valid = 'DECISION_ID: ' + first.decision.id + '\nACTION: {"type":"move","from":"e2","to":"e4"}';
    expect(first.decision.sourceRequired).toBe(true);
    expect(first.decision.packet.text).toContain('CHAT PROTOCOL v1.2');
    expect((await send(first.decision, 'DECISION_ID: ' + other.decision.id + '\nnot an action')).json())
      .toMatchObject({ code: 'WRONG_MATCH', remaining: 2 });
    expect((await send(first.decision, valid, false)).json()).toMatchObject({ code: 'SOURCE_CONFIRMATION_REQUIRED', remaining: 2 });
    expect((await send(first.decision, 'DECISION_ID: damaged\nACTION: {}')).json()).toMatchObject({ code: 'FORMAT_ERROR', remaining: 1 });
    expect(arena.match(first.matchId).session?.revision).toBe(0);
    expect((await send(first.decision, valid)).statusCode).toBe(200);
    const next = arena.currentDecision(first.matchId)!;
    expect((await send(next, valid)).json()).toMatchObject({ code: 'STALE_DECISION', remaining: 2 });
    expect(arena.currentDecision(first.matchId)?.attempts).toBe(0);
    const audit = arena.privateAudit(first.session);
    expect(audit.attempts).toHaveLength(5);
    expect(audit.verifications).toHaveLength(5);
    const ok = audit.verifications.find(row => row.action === 'OK')!;
    expect(JSON.parse(ok.payload)).toMatchObject({ decisionId: first.decision.id, echoedId: first.decision.id,
      assignedEntrantId: first.decision.actor, sourceConfirmed: true, chatUsed: configuredChat, protocolVersion: '1.2.0' });
  } finally { await app.close(); }
});
test('old open packet is superseded at restart without resetting charged attempts', () => {
  const store = openStore(':memory:');
  try {
    const arena = new Arena(store);
    const { tour } = setup(arena);
    const match = tour.rounds[0].matches[0].id;
    arena.startMatch(match);
    const previous = arena.currentDecision(match)!;
    submit(arena, match, 'ACTION: invalid');
    store.run('UPDATE decisions SET packet=? WHERE id=?', JSON.stringify({ ...previous.packet, protocolVersion: '1.1.0' }), previous.id);
    const restarted = new Arena(store);
    const current = restarted.currentDecision(match)!;
    expect(current.id).not.toBe(previous.id);
    expect(current).toMatchObject({ revision: 0, attempts: 1, error: 'FORMAT_ERROR', packet: { protocolVersion: '1.2.0' } });
    expect(current.correction).toContain('DECISION_ID: ' + current.id);
  } finally { store.db.close(); }
});
test.each(gameIds)('%s completes through Arena decisions and replay', game => {
  const store = openStore(':memory:');
  try {
    const arena = new Arena(store);
    const { tour } = setup(arena, 2, 'round_robin', game);
    const match = tour.rounds[0].matches[0].id;
    const session = arena.startMatch(match).session!.id;
    const rng = random('arena-api-' + game);
    const chess = ['f2f3', 'e7e5', 'g2g4', 'd8h4'];
    const fleet = [['A1',4], ['F1',3], ['A3',3], ['E3',2], ['H3',2], ['A5',2], ['D5',1], ['F5',1], ['H5',1], ['J5',1]]
      .map(([start, length]) => ({ start, length, direction: 'H' }));
    for (let revision = 0; revision < 700; revision++) {
      const decision = arena.currentDecision(match);
      if (!decision) break;
      const state = arena.operator(session).state;
      const legal = games[game].getLegalActions(state, decision.actor);
      const choices = legal.choices as { type: string }[] | undefined;
      const coordinate = chess[revision];
      const action = extendedSmokeAction(game,state,legal,revision) ?? (game === 'chess' ? { type: 'move', from: coordinate.slice(0, 2), to: coordinate.slice(2, 4) }
        : !choices ? { type: 'place_fleet', ships: fleet }
        : game === 'holdem' ? choices.find(choice => choice.type === 'call' && revision % 2 === 1) ??
          choices.find(choice => choice.type === 'all_in') ?? choices.find(choice => choice.type === 'check') ?? choices[1]
        : game === 'durak' ? choices.find(choice => choice.type === 'defend') ?? choices[0]
        : choices.filter(choice => choice.type !== 'resign')[rng() % choices.filter(choice => choice.type !== 'resign').length]);
      expect(submit(arena, match, 'ACTION: ' + JSON.stringify(action)).accepted).toBe(true);
    }
    const replay = arena.replay(session);
    expect(replay.result.status).not.toBe('ongoing');
    expect(replay.result).not.toMatchObject({ reasonCode: 'SAFETY_LIMIT' });
    expect(replay.events).toHaveLength(replay.revision);
    expect(arena.tournament(tour.id).status).toBe('COMPLETED');
    expect(arena.rankings()).toHaveLength(2);
  } finally { store.db.close(); }
});

test('replay-only and dialogue keep separate Elo and only dialogue forwards the last opponent quote', () => {
  const store = openStore(':memory:');
  try {
    const arena = new Arena(store);
    const players = ['A', 'B'].map(name => arena.saveParticipant({ displayName: name, model: name }));
    for (const speechMode of ['REPLAY_ONLY', 'DIALOGUE'] as const) {
      const tour = arena.startTournament(arena.createTournament({ title: speechMode, game: 'chess',
        entrants: players.map(p => p.id), seed: 'distinct-speech-elo', fairness: { speechMode } }).id);
      const match = arena.startMatch(tour.rounds[0].matches[0].id);
      expect(submit(arena, match.id, 'ACTION: {"type":"move","from":"e2","to":"e4"}\nSAY: Distinct-quote')).toMatchObject({ accepted: true });
      const current = arena.currentDecision(match.id)!;
      for (const packet of [current.packet.text, current.packet.continuation]) {
        if (speechMode === 'DIALOGUE') expect(packet).toContain('[OPPONENT_SAY]\n"Distinct-quote"\n[/OPPONENT_SAY]');
        else {
          expect(packet).not.toContain('Distinct-quote');
          expect(packet).not.toContain('OPPONENT_SAY');
        }
      }
      expect(arena.replay(match.session!.id).events[0].say).toBe('Distinct-quote');
      expect(submit(arena, match.id, 'ACTION: {"type":"resign"}')).toMatchObject({ accepted: true });
    }
    const rankings = arena.rankings('chess');
    expect([...new Set(rankings.map(row => row.mode))].sort()).toEqual([
      'SHOWCASE/RESUME_SNAPSHOT/SAY/OFF', 'SHOWCASE/RESUME_SNAPSHOT/SAY_VIDEO/OFF',
    ]);
    expect(rankings).toHaveLength(4);
    expect(rankings.every(row => row.matches === 1)).toBe(true);
  } finally { store.db.close(); }
});

test('legacy active tournaments retain their dialogue or silence policy through protocol upgrade', () => {
  const store = openStore(':memory:');
  try {
    const arena = new Arena(store);
    const players = ['A', 'B'].map(name => arena.saveParticipant({ displayName: name, model: name }));
    for (const commentsEnabled of [true, false]) {
      const tour = arena.startTournament(arena.createTournament({ title: 'Legacy ' + commentsEnabled, game: 'chess',
        entrants: players.map(p => p.id), fairness: { commentsEnabled } }).id);
      const matchId = tour.rounds[0].matches[0].id;
      arena.startMatch(matchId);
      expect(submit(arena, matchId, 'ACTION: {"type":"move","from":"e2","to":"e4"}' +
        (commentsEnabled ? '\nSAY: Legacy-quote' : '')).accepted).toBe(true);
      const old = arena.currentDecision(matchId)!;
      const row = JSON.parse(store.get<{ config: string }>('SELECT config FROM tournaments WHERE id=?', tour.id)!.config);
      delete row.fairness.speechMode;
      store.run('UPDATE tournaments SET config=? WHERE id=?', JSON.stringify(row), tour.id);
      store.run('UPDATE decisions SET packet=? WHERE id=?', JSON.stringify({ ...old.packet, protocolVersion: '1.1.0' }), old.id);
      const restarted = new Arena(store);
      expect(restarted.tournament(tour.id).fairness.speechMode).toBe(commentsEnabled ? 'DIALOGUE' : 'REPLAY_ONLY');
      expect(restarted.tournament(tour.id).fairness.commentsEnabled).toBe(commentsEnabled);
      const newPacket = restarted.currentDecision(matchId)!;
      expect(newPacket.id).not.toBe(old.id);
      expect(newPacket.packet.text.includes('Legacy-quote')).toBe(commentsEnabled);
      expect(newPacket.packet.text.includes('SAY:')).toBe(commentsEnabled);
    }
  } finally { store.db.close(); }
});

test('custom match creates one active pairing atomically, accepts decisions and preserves draws',()=>{
  const store=openStore(':memory:');try{
    const arena=new Arena(store),people=['Custom A','Custom B','Custom C'].map(name=>arena.saveParticipant({displayName:name,model:name}));
    expect(()=>arena.createCustomMatch({title:'Invalid',game:'nim',entrants:people.map(p=>p.id)})).toThrow();
    expect(arena.tournaments()).toHaveLength(0);
    const match=arena.createCustomMatch({title:'Custom',game:'tictactoe',entrants:people.slice(0,2).map(p=>p.id),seed:'duel-qa'});
    expect(match.status).toBe('IN_PROGRESS');expect(match.tournament.customMatch).toBe(true);expect(match.tournament.format).toBe('round_robin');expect(match.session).not.toBeNull();
    for(const cell of ['A1','B2','C3','A3','C1','B1','B3','C2','A2'])expect(submit(arena,match.id,'ACTION: '+JSON.stringify({type:'place',cell})).accepted).toBe(true);
    expect(arena.match(match.id).result).toMatchObject({draw:true});expect(arena.tournament(match.tournamentId).status).toBe('COMPLETED');expect(arena.matchList()).toHaveLength(1);
  }finally{store.db.close();}
});

// Setup ranks must remain private even after the first player commits an army.
test('stratego hides both army layouts in the public API, opponent packet and replay', async()=>{
  const { app, arena }=createServer({store:openStore(':memory:')});
  try {
    const {tour}=setup(arena,2,'round_robin','stratego');const match=arena.startMatch(tour.rounds[0].matches[0].id);
    const ranks=[1,1,8,5,4,4,4,3,2,1,1,6].flatMap((n,r)=>Array<number>(n).fill(r));
    expect(submit(arena,match.id,'ACTION: '+JSON.stringify({type:'setup',ranks})).accepted).toBe(true);
    const next=arena.currentDecision(match.id)!;
    const visible=JSON.parse(next.packet.text.split('[YOUR_VISIBLE_STATE]\n')[1].split('\n[/YOUR_VISIBLE_STATE]')[0]);
    expect(visible.publicState.board.every((p:unknown)=>p===null)).toBe(true);
    expect(visible.privateStateForActor.ownBoard.every((p:unknown)=>p===null)).toBe(true);
    expect(arena.replay(match.session!.id).events[0].events).toEqual([{type:'setup_committed',seat:0}]);
    expect(submit(arena,match.id,'ACTION: '+JSON.stringify({type:'setup',ranks:[...ranks].reverse()})).accepted).toBe(true);
    const reply=await app.inject('/api/v1/gamesessions/'+match.session!.id+'/public');expect(reply.statusCode).toBe(200);
    const board=reply.json().board.board as ({rank:number|null}|null)[];
    expect(board.filter(Boolean)).toHaveLength(80);expect(board.every(p=>p===null||p.rank===null)).toBe(true);
    const first=arena.currentDecision(match.id)!;
    const own=JSON.parse(first.packet.text.split('[YOUR_VISIBLE_STATE]\n')[1].split('\n[/YOUR_VISIBLE_STATE]')[0]).privateStateForActor.ownBoard as ({seat:number;rank:number|null}|null)[];
    expect(own.filter(p=>p?.seat===0&&p.rank!==null)).toHaveLength(40);expect(own.filter(p=>p?.seat===1&&p.rank!==null)).toHaveLength(0);
  } finally {await app.close();}
});

test('viewer-only puzzle progress is revision accurate and never changes public replay or decision packets', async () => {
  const store = openStore(':memory:');
  const { arena, app } = createServer({ store });
  try {
    for (const game of ['tiles2048', 'wordle'] as const) {
      const { tour } = setup(arena, 2, 'round_robin', game);
      const match = arena.startMatch(tour.rounds[0].matches[0].id);
      const sessionId = match.session!.id;
      const path = '/api/v1/matches/' + match.id;
      const replayPath = '/api/v1/replays/' + sessionId;
      const field = game === 'tiles2048' ? 'boards' : 'wordHistory';
      const action = game === 'tiles2048' ? {type:'move',direction:'left'} : {type:'guess',word:'qqqqq'};
      expect(submit(arena, match.id, 'ACTION: ' + JSON.stringify(action)).accepted).toBe(true);
      const spectator = (await app.inject(path + '?view=spectator')).json();
      const ordinary = (await app.inject(path)).json();
      expect(spectator.session.revision).toBe(1);
      expect(spectator.session.spectatorBoard).toHaveProperty(field);
      expect(ordinary.session).not.toHaveProperty('spectatorBoard');
      expect(ordinary.session.board).not.toHaveProperty(field);
      expect((await app.inject('/api/v1/gamesessions/' + sessionId + '/public')).json().board).not.toHaveProperty(field);
      const before = arena.currentDecision(match.id)!.packet;
      for (const packet of [before.text, before.continuation]) {
        if (packet) {
          expect(packet).not.toContain('"' + field + '"');
          if (game === 'wordle') expect(packet).not.toContain('qqqqq');
        }
      }
      const replay = (await app.inject(replayPath + '?view=spectator')).json();
      const publicReplay = (await app.inject(replayPath)).json();
      expect(replay.spectatorFrames['1']).toEqual(spectator.session.spectatorBoard);
      expect(replay.spectatorFrames['0'][field]).not.toEqual(replay.spectatorFrames['1'][field]);
      expect(replay.events).toEqual(publicReplay.events);
      expect(publicReplay).not.toHaveProperty('spectatorFrames');
      expect(publicReplay.events[0].board).not.toHaveProperty(field);
      if (game === 'wordle') expect(replay.spectatorFrames['1']).not.toHaveProperty('secret');
      // The constructor validates old canonical event hashes; spectator reads must not quarantine the session.
      const restarted = new Arena(store);
      expect(restarted.match(match.id).session?.status).toBe('IN_PROGRESS');
      expect(restarted.currentDecision(match.id)!.packet).toEqual(before);
    }
  } finally { await app.close(); }
});


test('history lists keep every saved row visible when one stored tournament config fails validation',async()=>{
  const store=openStore(':memory:');const {arena,app}=createServer({store});
  try{
    const players=['History A','History B'].map(name=>arena.saveParticipant({displayName:name,model:name}));
    const make=(title:string)=>arena.createCustomMatch({title,game:'chess',entrants:players.map(p=>p.id)});
    const old=make('Legacy match'),good=make('Current match');
    const original=store.get<{config:string}>('SELECT config FROM tournaments WHERE id=?',old.tournamentId)!.config;
    const damaged=JSON.stringify({...JSON.parse(original),legacyUnknown:true});
    store.run('UPDATE tournaments SET config=? WHERE id=?',damaged,old.tournamentId);
    for(const [path,id] of [['tournaments',old.tournamentId],['matches',old.id],['replays',old.session!.id]] as const){
      const response=await app.inject('/api/v1/'+path);expect(response.statusCode).toBe(200);
      const rows=response.json();expect(rows).toHaveLength(2);expect(rows.find((r:{id:string})=>r.id===id)).toMatchObject({title:'Legacy match',listIssue:expect.stringContaining('config')});
    }
    expect((await app.inject('/api/v1/matches/'+good.id)).statusCode).toBe(200);
    expect((await app.inject('/api/v1/matches/'+old.id)).json()).toMatchObject({code:'STORED_CONFIG'});
    expect((await app.inject('/api/v1/replays/'+old.session!.id+'?view=spectator')).statusCode).toBe(200);
    expect(arena.dashboard().recent).toHaveLength(2);
    expect(store.get<{config:string}>('SELECT config FROM tournaments WHERE id=?',old.tournamentId)?.config).toBe(damaged);
  }finally{await app.close();}
});

test('legacy optional false markers load without rewriting stored configs or changing a game',()=>{
  const store=openStore(':memory:');try{
    const arena=new Arena(store);
    const players=['Legacy A','Legacy B'].map(name=>arena.saveParticipant({displayName:name,model:name}));
    const tour=arena.createTournament({title:'Legacy flags',game:'chess',entrants:players.map(p=>p.id)});
    const row=store.get<{config:string}>('SELECT config FROM tournaments WHERE id=?',tour.id)!;
    const raw=JSON.stringify({...JSON.parse(row.config),customMatch:false,humanRelay:false,humanAutomatic:false,humanSide:null});
    store.run('UPDATE tournaments SET config=? WHERE id=?',raw,tour.id);
    expect(arena.tournament(tour.id).customMatch).toBeUndefined();
    expect(arena.tournaments().find(t=>t.id===tour.id)?.listIssue).toBeUndefined();
    expect(store.get<{config:string}>('SELECT config FROM tournaments WHERE id=?',tour.id)?.config).toBe(raw);
  }finally{store.db.close();}
});
