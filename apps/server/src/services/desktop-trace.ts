import { createHash, randomUUID } from 'node:crypto';
import type { DesktopTrace, TraceEvent, TraceInput, TraceOutcome } from '../../../../packages/shared/src/desktop-trace.js';
import { json, type Store } from '../db/store.js';

const cap = 96, retention = 5000, reportLimit = 1200;
const checkpoint = new Set(['status_start','status_ready','catalogue_start','catalogue_ready','packet_selected','chat_dispatch','pacing','challenge_open','challenge_done','first_reasoning','first_text',
  'stream_progress','stream_done','desktop_deadline','arena_retry','context_fallback','judge_start','stop_requested']);
const safeCode = (code?: string) => code === undefined ? undefined : /^[\w-]{1,64}$/.test(code) ? code : 'UNCLASSIFIED';
export const reportModel = (modelId: string) => /^[a-zA-Z0-9_./:+-]{1,150}$/.test(modelId)
  ? modelId : 'model-' + createHash('sha256').update(modelId).digest('hex').slice(0, 12);
export function startDesktopTrace(input: Omit<DesktopTrace,'id'|'startedAt'|'elapsedMs'|'events'|'outcome'|'dropped'>,
  save: (trace: DesktopTrace) => void, update: (event: TraceEvent) => void = () => {}) {
  const start = performance.now();
  const result: DesktopTrace = { ...input, id: randomUUID(), startedAt: new Date().toISOString(), elapsedMs: 0,
    events: [], outcome: 'working', dropped: 0 };
  const elapsed = () => Math.max(0, Math.round(performance.now() - start));
  function add(input: TraceInput) {
    const { kind,durationMs,sha256,status,bytes,baselineBytes,historyChars,counts,request,index,attempt,code,packet,note,recovery,rateScope,retryAfterSeconds } = input;
    const event: TraceEvent = { kind,durationMs,sha256:sha256 && /^[a-f0-9]{64}$/.test(sha256) ? sha256 : undefined,status,bytes,baselineBytes,historyChars,request,index,attempt,code:safeCode(code),packet,note,recovery,rateScope,retryAfterSeconds,
      counts: counts && { reasoning:counts.reasoning,text:counts.text,chars:counts.chars,heartbeat:counts.heartbeat,longestGapMs:counts.longestGapMs,visibleChars:counts.visibleChars,sinceLastTextMs:counts.sinceLastTextMs },
      elapsedMs: elapsed() };
    result.elapsedMs = event.elapsedMs;
    // Keep the first checkpoints and recent tail, not an unbounded SSE dump.
    if (result.events.length >= cap) { result.events.splice(40, 1); result.dropped++; }
    result.events.push(event);
    if (checkpoint.has(kind)) save(result);
    update(event);
  }
  function finish(outcome: TraceOutcome) {
    result.outcome=outcome;
    result.elapsedMs=elapsed();
    save(result);
  }
  save(result);
  return { id: result.id, add, finish };
}
export type TurnTrace = ReturnType<typeof startDesktopTrace>;

const qs = (list: number[]) => {
  if (!list.length) return null;
  const sorted = [...list].sort((a,b)=>a-b);
  return { n:sorted.length,p50:sorted[Math.ceil(sorted.length*0.5)-1],p95:sorted[Math.ceil(sorted.length*0.95)-1],max:sorted.at(-1)! };
};
export function summarize(traces: DesktopTrace[]) {
  const groups = new Map<string,DesktopTrace[]>();
  for (const row of traces) if (row.kind==='move' && row.modelId && row.outcome!=='working') {
    const key=row.modelId+'|'+row.profile;
    const group=groups.get(key)??[];
    group.push(row); groups.set(key,group);
  }
  return [...groups.values()].map(rows=>{
    const {modelId,profile}=rows[0];
    const accepted=rows.filter(row=>row.outcome==='accepted');
    const between=(from:TraceStageKeys,to:TraceStageKeys)=>qs(accepted.flatMap(row=>{
      const begin=row.events.find(e=>from.includes(e.kind));
      const end=row.events.find(e=>to.includes(e.kind));
      return begin&&end&&end.elapsedMs>=begin.elapsedMs?[end.elapsedMs-begin.elapsedMs]:[];
    }));
    const packets=rows.flatMap(row=>row.events.filter(e=>e.kind==='packet_selected'));
    return { modelId, profile, moves:rows.length, accepted:accepted.length, total:qs(accepted.map(t=>t.elapsedMs)),
      firstSignal:between(['chat_dispatch'],['first_reasoning','first_text']),
      firstText:between(['chat_dispatch'],['first_text']), visibleToDone:between(['first_text'],['stream_done']), judge:between(['judge_start'],['judge_done']),
      pacing:rows.filter(row=>row.events.some(e=>e.kind==='pacing')).length,
      retries:rows.filter(row=>row.events.some(e=>e.kind==='desktop_retry'||e.kind==='arena_retry')).length,
      challenges:rows.filter(row=>row.events.some(e=>e.kind==='challenge_open')).length,
      savedBytes:packets.reduce((sum,v)=>sum+((v.baselineBytes??v.bytes??0)-(v.bytes??0)),0) };
  });
}
type TraceStageKeys = readonly TraceEvent['kind'][];
export class DesktopTraces {
  private writes = 0;
  constructor(private readonly store: Store, private readonly onError: () => void = () => {}) {
    // Incomplete checkpoint entries are preserved after a process restart.
    try { store.run("UPDATE desktop_traces SET outcome='interrupted' WHERE outcome='working'"); this.prune(); }
    catch { this.onError(); }
  }
  private prune() {
    this.store.run('DELETE FROM desktop_traces WHERE rowid < COALESCE((SELECT rowid FROM desktop_traces ORDER BY rowid DESC LIMIT 1 OFFSET ?),0) AND outcome<>?',
      retention-1,'working');
  }
  save = (trace: DesktopTrace) => {
    try {
      this.store.run('INSERT INTO desktop_traces(id,match_id,outcome,payload) VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET outcome=excluded.outcome,payload=excluded.payload',
        trace.id,trace.matchId,trace.outcome,json(trace));
      if (++this.writes%100===0) this.prune();
    } catch { this.onError(); } // telemetry may not abort the match.
  };
  read(matchId: string, requested = reportLimit) {
    const rows=this.store.all<{payload:string;outcome:TraceOutcome}>(
      'SELECT payload,outcome FROM desktop_traces WHERE match_id=? ORDER BY rowid DESC LIMIT ?',matchId,Math.min(requested,reportLimit));
    return rows.flatMap((r)=>{
      try {
        const parsed = JSON.parse(r.payload) as DesktopTrace;
        return [{ ...parsed,outcome:r.outcome }];
      } catch { return []; }
    });
  }
  report(matchId: string, exportAll=false) {
    const traces=this.read(matchId);
    return { schema:1, system:{platform:process.platform,node:process.version,transport:'autoplay'}, generatedAt:new Date().toISOString(), maxTraces:reportLimit,
      reportSample:traces.length, stats:summarize(traces), traces:exportAll?traces:traces.slice(0,35) };
  }
}
