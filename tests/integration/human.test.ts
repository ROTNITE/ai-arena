import { randomUUID } from 'node:crypto';
import { expect, test } from 'vitest';
import { createServer } from '../../apps/server/src/api.js';
import { openStore } from '../../apps/server/src/db/store.js';

test('human turn is judged without spending attempts and never affects model Elo', async () => {
  const { arena, app } = createServer({ store: openStore(':memory:') });
  try {
    const opponent = arena.saveParticipant({ displayName: 'Opponent', model: 'Fixture' });
    const match = arena.createHumanMatch({ opponentId: opponent.id, game: 'chess', side: 0 });
    const human = match.humanPlay!;
    expect(human.seat).toBe(0);
    expect(arena.participants().some(p => p.participantType === 'human')).toBe(false);
    const decision = human.decision!;
    const send = (action: object) => app.inject({ method: 'POST', url: '/api/v1/decisions/' + decision.id + '/human-action',
      payload: { matchId: match.id, expectedRevision: decision.revision, clientRequestId: randomUUID(), action } });
    expect((await send({type:'move',from:'e2',to:'e5'})).statusCode).toBe(422);
    expect(arena.currentDecision(match.id)?.attempts).toBe(0);
    expect((await send({type:'resign'})).statusCode).toBe(200);
    expect(arena.match(match.id).status).toBe('COMPLETED');
    expect(arena.rankings()).toEqual([]);
  } finally { await app.close(); }
});

test('hidden games reject manual-only opponents', async () => {
  const { arena, app } = createServer({ store: openStore(':memory:') });
  try {
    const opponent = arena.saveParticipant({ displayName: 'Opponent', model: 'Fixture' });
    const result = await app.inject({method:'POST',url:'/api/v1/matches/human',payload:{opponentId:opponent.id,game:'holdem'}});
    expect(result.statusCode).toBe(422);
    expect(arena.matchList()).toEqual([]);
  } finally { await app.close(); }
});
