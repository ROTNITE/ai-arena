import type { GameId } from '../../../../packages/core/src/game.js';

export interface AIRequest {
  decisionId: string; participantId: string; promptText: string; promptHash: string;
  metadata: { gameId: GameId; contextMode: string; attempt: number };
}
export interface AIResponse { rawText: string; source: 'manual' | 'mock' | 'api'; receivedAt: string }
export interface AITransport {
  readonly kind: AIResponse['source'];
  acquireResponse(request: AIRequest): Promise<AIResponse>;
}
export class ManualClipboardTransport implements AITransport {
  readonly kind = 'manual';
  #pending = new Map<string, (response: AIResponse) => void>();
  acquireResponse(request: AIRequest): Promise<AIResponse> {
    if (this.#pending.has(request.decisionId)) return Promise.reject(new Error('DECISION_ALREADY_PENDING'));
    return new Promise(resolve => this.#pending.set(request.decisionId, resolve));
  }
  submit(decisionId: string, rawText: string, receivedAt: string): AIResponse {
    const response = { source: this.kind, rawText, receivedAt } as const;
    this.#pending.get(decisionId)?.(response);
    this.#pending.delete(decisionId);
    return response;
  }
}
export class MockTransport implements AITransport {
  readonly kind = 'mock';
  constructor(private readonly fixture: (request: AIRequest) => string) {}
  async acquireResponse(request: AIRequest): Promise<AIResponse> {
    return { source: this.kind, rawText: this.fixture(request), receivedAt: new Date().toISOString() };
  }
}
export class UnconfiguredApiTransport implements AITransport {
  readonly kind = 'api';
  async acquireResponse(): Promise<AIResponse> { throw new Error('NOT_CONFIGURED'); }
}
