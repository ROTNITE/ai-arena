export type TraceStage = 'turn_start' | 'status_start' | 'status_ready' | 'catalogue_start' | 'catalogue_ready' |
  'game_ready' | 'chat_check' | 'chat_checked' | 'context_changed' | 'context_fallback' |
  'packet_selected' | 'memory_start' | 'memory_ready' | 'chat_dispatch' | 'http_headers' | 'desktop_meta' |
  'pacing' | 'challenge_open' | 'challenge_done' | 'desktop_retry' | 'resume_wait' | 'context_warning' |
  'first_reasoning' | 'first_text' | 'stream_done' | 'stream_end' | 'stream_error' | 'stream_progress' | 'desktop_deadline' |
  'arena_retry' | 'judge_start' | 'judge_parse' | 'judge_apply' | 'judge_persist' | 'next_packet_ready' | 'judge_done' | 'refresh_done' | 'stop_requested' | 'desktop_stop' | 'run_close';

export type PacketKind = 'full' | 'fast_full' | 'fast_continuation' | 'correction';
export type TraceNote = 'connection_recovery' | 'context_renewed' | 'context_limit' | 'desktop_notice' | 'no_chat_metadata' |
  'chat_replaced' | 'chat_verified' | 'cache_unknown' | 'full_required' | 'order_unconfirmed';
export type TraceInput = {
  kind: TraceStage; durationMs?: number; sha256?: string; status?: number; bytes?: number; baselineBytes?: number; historyChars?: number;
  counts?: { reasoning: number; text: number; chars: number; heartbeat: number; longestGapMs: number; visibleChars: number; sinceLastTextMs?: number };
  request?: number; index?: number; attempt?: number; code?: string; packet?: PacketKind; note?: TraceNote; recovery?: boolean;
  rateScope?: 'daily' | 'model' | 'modality' | 'account' | 'unknown'; retryAfterSeconds?: number;
};
export type TraceEvent = TraceInput & { elapsedMs: number };
export type TraceOutcome = 'working' | 'accepted' | 'rejected' | 'paused' | 'stopped' | 'completed' | 'interrupted';
export type DesktopTrace = {
  id: string; runId: string; matchId: string; sessionId?: string; decisionId?: string; modelId?: string;
  revision?: number; game?: string; transport?: 'arena_desktop'|'official_chat_api'; contextMode?: string; startedAt: string; elapsedMs: number; events: TraceEvent[];
  outcome: TraceOutcome; profile: 'classic' | 'fast'; dropped: number; kind: 'run' | 'move';
};
