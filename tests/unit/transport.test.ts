import { expect, test } from 'vitest';
import { ManualClipboardTransport, MockTransport, UnconfiguredApiTransport, type AIRequest } from '../../apps/server/src/transport/index.js';

test('operator confirms manual transport and future API stub stays offline', async () => {
  const input: AIRequest = { decisionId: 'decision', participantId: 'model', promptText: 'question', promptHash: 'hash',
    metadata: { gameId: 'chess', contextMode: 'STATELESS_TURN', attempt: 1 } };
  const manual = new ManualClipboardTransport();
  const pending = manual.acquireResponse(input);
  await expect(manual.acquireResponse(input)).rejects.toThrow('DECISION_ALREADY_PENDING');
  const answer = 'ACTION: {"type":"resign"}';
  manual.submit(input.decisionId, answer, '2026-11-04T00:00:00Z');
  await expect(pending).resolves.toMatchObject({ rawText: answer, source: 'manual' });
  await expect(new MockTransport(() => answer).acquireResponse(input)).resolves.toMatchObject({ rawText: answer, source: 'mock' });
  await expect(new UnconfiguredApiTransport().acquireResponse()).rejects.toThrow('NOT_CONFIGURED');
});
