import { z } from 'zod';
import type { TraceInput, TraceNote } from '../../../../packages/shared/src/desktop-trace.js';

export type DesktopChallenge = 'recaptcha' | 'cloudflare';
export type DesktopNotice = DesktopChallenge | null;
type RateNotice = Pick<TraceInput, 'rateScope' | 'retryAfterSeconds'>;
export class DesktopError extends Error {
  constructor(readonly code: string, message: string, readonly challenge?: DesktopChallenge, readonly rate?: RateNotice) { super(message); }
}
export const desktopModelSchema = z.object({
  id: z.string().trim().min(1).max(200),
  name: z.string().trim().max(200),
  org_display: z.string().trim().max(120).optional(),
  org: z.string().trim().max(120).optional(),
  color: z.string().regex(/^#[a-f0-9]{6}$/i).optional(),
  is_router: z.boolean().optional(),
});
export type DesktopModel = z.infer<typeof desktopModelSchema>;
const desktopStatusSchema = z.object({
  app_version: z.string().regex(/^\d+\.\d+\.\d+(?:[-+].*)?$/),
  desktop: z.boolean(),
  authenticated: z.boolean(),
  current_account_id: z.string().nullable().optional(),
  engine: z.object({ challenge: z.enum(['recaptcha', 'cloudflare']).nullable().optional(), ready: z.boolean().optional() }),
  workspace_chosen: z.boolean().optional(),
  offline: z.boolean().optional(),
  arena_unavailable: z.unknown(),
});
const desktopMemorySchema = z.object({
  enabled: z.boolean(), folder: z.string().nullable().optional(), global: z.string().optional(),
});
const limit = 1024 * 1024;
const textLimit = 128 * 1024;
const decoder = () => new TextDecoder('utf-8', { fatal: true });
const timeout = (signal: AbortSignal | undefined, ms: number) => {
  const deadline = AbortSignal.timeout(ms);
  return signal ? AbortSignal.any([signal, deadline]) : deadline;
};
type DesktopDeadlines = { idleMs: number; totalMs: number };
const desktopDeadlines: DesktopDeadlines = {idleMs: 10 * 60_000, totalMs: 30 * 60_000};
function watchDesktop(signal: AbortSignal, {idleMs,totalMs}: DesktopDeadlines) {
  const controller = new AbortController();
  let lastProgress = performance.now();
  let latest: DesktopNotice = null;
  let failure: {code: string; quietMs: number} | undefined;
  let idle: ReturnType<typeof setTimeout>;
  function expire(code: string, message: string) {
    if (controller.signal.aborted || signal.aborted) return;
    failure = {code, quietMs: Math.round(performance.now() - lastProgress)};
    controller.abort(new DesktopError(code, message + ' Ход не применён. Можно продолжить с той же позиции.', latest ?? undefined));
  }
  function progress() {
    clearTimeout(idle);
    lastProgress = performance.now();
    idle = setTimeout(() => expire('DESKTOP_IDLE_TIMEOUT','Arena Desktop не прислал новых данных ответа за отведённое время.'),idleMs);
    idle.unref();
  }
  progress();
  const total = setTimeout(() => expire('DESKTOP_TOTAL_TIMEOUT','Достигнут общий предел ожидания одного запроса Arena Desktop.'),totalMs);
  total.unref();
  return {signal:AbortSignal.any([signal,controller.signal]), progress,
    challenge(value: DesktopNotice) { if(value!==latest) { latest=value;progress(); } },
    expired:()=>failure,
    close(){clearTimeout(idle);clearTimeout(total);}};
}
const asObject = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
export function isGenerationError(text: unknown): boolean {
  return typeof text === 'string' && text.length < 250 &&
    /^(?:[\p{L}\p{N}][\p{L}\p{N}_. :+/-]{0,100}\r?\n[ \t]*)?Something went wrong with this response[,.]?[ \t]+please try again[.!]?$/iu.test(text.trim());
}
const generationError = () => new DesktopError('DESKTOP_GENERATION', 'Модель не сгенерировала ответ. Ход и число попыток не изменились.');
function rateNotice(details:Record<string,unknown>={}) {
  const message=(typeof details.message==='string'?details.message:typeof details.error==='string'?details.error:'').slice(0,600);
  const rateScope=/daily(?: (?:usage|spend|request|credit))? (?:limit|quota)/i.test(message)?'daily'
    :/that model is rate-limited/i.test(message)?'model'
    :/the (?:text|image|video|code|web search) rate limit/i.test(message)?'modality'
    :/rate-limiting this account/i.test(message)?'account':'unknown';
  const rawWait=details.wait??details.retry_after??details.retryAfterSeconds;
  const wait=(typeof rawWait==='number'||typeof rawWait==='string'&&/^\d+(?:\.\d+)?$/.test(rawWait))&&Number.isFinite(Number(rawWait))?Math.ceil(Number(rawWait)):0;
  return {rateScope,retryAfterSeconds:wait>0?Math.min(wait,86400):undefined} as const;
}
function classify(code: unknown, status?: number, details?:Record<string,unknown>) {
  if (code === 'challenge' || code === 'recaptcha') return new DesktopError('DESKTOP_CHALLENGE', 'Завершите проверку человека в Arena Desktop и продолжите матч.', 'recaptcha');
  if (code === 'cloudflare') return new DesktopError('DESKTOP_CHALLENGE', 'Завершите проверку Cloudflare в Arena Desktop и продолжите матч.', 'cloudflare');
  if (status === 429 || code === 'rate_limit') {
    const {rateScope,retryAfterSeconds}=rateNotice(details);
    const cause={daily:'Исчерпан дневной лимит',model:'Временный лимит этой модели',modality:'Лимит текстовых запросов',account:'Временный лимит аккаунта',unknown:'Ограничение запросов'}[rateScope];
    const hint=retryAfterSeconds && rateScope!=='daily'?' Клиент предлагает подождать ≈ '+retryAfterSeconds+' с.':' Сверьте лимит и активный аккаунт в Arena Desktop.';
    return new DesktopError('DESKTOP_RATE_LIMIT',cause+' на стороне Arena.'+hint+' После снятия ограничения можно продолжить с того же хода.',undefined,{rateScope,retryAfterSeconds});
  }
  if (status === 401 || code === 'auth') return new DesktopError('DESKTOP_AUTH', 'Войдите в свой аккаунт в Arena Desktop и продолжите матч.');
  if (status === 409 || code === 'busy') return new DesktopError('DESKTOP_BUSY', 'Arena Desktop ещё обрабатывает ответ в этом чате. Дождитесь завершения и продолжите матч.');
  if (code === 'unsupported_selection') return new DesktopError('DESKTOP_MODEL', 'Модель недоступна в Direct / Text. Обновите каталог Arena Desktop.');
  if (code === 'session_full' || code === 'context_limit') return new DesktopError('DESKTOP_CONTEXT', 'Чат Arena Desktop исчерпал контекст. Продолжите автоигру, чтобы отправить полный пакет текущего хода в новый чат.');
  return new DesktopError('DESKTOP_RESPONSE', 'Arena Desktop не вернул завершённый ответ. Посмотрите ошибку в соответствующем чате и продолжите матч.');
}
const compatible = () => new DesktopError('DESKTOP_PROTOCOL', 'Не удалось распознать локальный интерфейс Arena Desktop. Проверьте версию и порт клиента.');
async function bodyText(response: Response) {
  const reader = response.body?.getReader();
  if (!reader) return '';
  const utf8 = decoder();
  let size = 0;
  let body = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return body + utf8.decode();
      size += value.byteLength;
      if (size > limit) throw compatible();
      body += utf8.decode(value, { stream: true });
    }
  } finally { void reader.cancel().catch(() => undefined); reader.releaseLock(); }
}

type MoveRequest = {
  chatId: string; modelId: string; prompt: string; signal: AbortSignal;
  preparePrompt?:()=>string;
  onChallenge: (challenge: DesktopNotice) => void;
  onTrace?: (event: TraceInput) => void;
};

const numberField = (value:unknown) => typeof value==='number' && Number.isSafeInteger(value) && value>=0 ? Math.min(value,100000000) : undefined;
const errorCodes = new Set(['model','network','no_reply','server','rate_limit','http','auth','busy','challenge','cloudflare','recaptcha','session_full',
  'bad_request','unsupported_selection','stalled','empty','unauthorized','offline','context_limit']);
export async function desktopReply(response: Response, request: Pick<MoveRequest, 'chatId' | 'onChallenge' | 'onTrace'>,
  active?: { signal: AbortSignal; progress: () => void }) {
  const reader = response.body?.getReader();
  if (!reader || !/^text\/event-stream\b/i.test(response.headers.get('content-type') ?? '')) throw compatible();
  let buffer = '';
  let bytes = 0;
  let seenMeta = false;
  let awaiting: DesktopNotice = null;
  const counts={reasoning:0,text:0,chars:0,heartbeat:0,longestGapMs:0,visibleChars:0};
  let lastText: number|undefined, lastReplacement: string | undefined;
  let lastChunk=performance.now(), lastReport=lastChunk;
  const trace=(item:TraceInput)=>request.onTrace?.(item);
  const utf8 = decoder();
  function event(block: string): string | undefined {
    const data = block.split(/\r?\n/).flatMap(line => line.startsWith('data:') ? [line.slice(5).replace(/^ /, '')] : []);
    if (!data.length) return;
    let raw: Record<string, unknown>;
    try { raw = asObject(JSON.parse(data.join('\n'))); } catch { trace({kind:'stream_error',code:'INVALID_SSE'}); throw compatible(); }
    if (raw.type === 'meta') {
      if (raw.chat_id !== request.chatId || raw.mode !== 'direct' || raw.modality !== 'text' || raw.dual !== false) throw compatible();
      if(!seenMeta) trace({kind:'desktop_meta'});
      seenMeta = true;
    } else if (raw.type === 'challenge') {
      if (raw.kind !== 'recaptcha' && raw.kind !== 'cloudflare') throw compatible();
      awaiting = raw.kind;
      trace({kind:'challenge_open',code:raw.kind});
      request.onChallenge(awaiting);
    } else if (raw.type === 'challenge_done') {
      awaiting = null;
      trace({kind:'challenge_done'});
      request.onChallenge(null);
    } else if (raw.type === 'reasoning' && typeof raw.text==='string' && raw.text.trim()) {
      active?.progress();
      if(counts.reasoning++===0) trace({kind:'first_reasoning'});
      counts.chars+=raw.text.length;
    } else if ((raw.type === 'text'||raw.type === 'text_replace') && typeof raw.text==='string' && raw.text.trim()) {
      if(raw.type==='text' || raw.text!==lastReplacement) active?.progress();
      lastReplacement=raw.type==='text_replace'?raw.text:undefined;
      if(counts.text++===0) trace({kind:'first_text',recovery:raw.type==='text_replace'});
      lastText=performance.now();
      counts.visibleChars=raw.type==='text_replace'?raw.text.length:counts.visibleChars+raw.text.length;
    } else if (raw.type === 'ping') {
      counts.heartbeat++;
    } else if (raw.type === 'auto_retry') {
      trace({kind:'desktop_retry',attempt:numberField(raw.attempt),index:numberField(raw.max),code:typeof raw.code==='string'&&(errorCodes.has(raw.code)||raw.code==='account_switch')?raw.code:undefined});
    } else if(raw.type==='account_switched') {
      trace({kind:'desktop_retry',code:'account_switch'});
    } else if (raw.type === 'notice' && typeof raw.text==='string') {
      const message=raw.text.slice(0,500).toLowerCase();
      const note:TraceNote = message.includes('pacing requests') ? 'desktop_notice' :
        /no longer has this conversation|session is full|fresh arena.ai session|new arena.ai session|fresh context.*summary/.test(message) ? 'context_renewed' :
        /connection.*dropped|still waiting for arena.ai|recover.*reply/.test(message) ? 'connection_recovery' :
        /context limit|conversation is getting long/.test(message) ? 'context_limit':'desktop_notice';
      trace({kind:message.includes('pacing requests')?'pacing':note==='context_renewed'?'context_changed':
        note==='connection_recovery'?'resume_wait':'context_warning',note});
    } else if (raw.type === 'error') {
      const code = typeof raw.code==='string' && errorCodes.has(raw.code)?raw.code:'UNCLASSIFIED';
      trace({kind:'stream_error',code,counts:{...counts},...(raw.code==='rate_limit'?rateNotice(raw):{})});
      if (raw.code === 'model' && raw.retry === true) throw generationError();
      if (!['rate_limit', 'auth', 'busy', 'challenge', 'cloudflare', 'recaptcha'].includes(String(raw.code)) && isGenerationError(raw.message)) throw generationError();
      throw classify(raw.code,undefined,raw);
    } else if (raw.type === 'done') {
      if (awaiting) throw classify(awaiting);
      if (!seenMeta || raw.chat_id !== request.chatId || raw.dual !== false) throw compatible();
      const answer=typeof raw.text_a === 'string'?raw.text_a:'';
      trace({kind:'stream_done',bytes:Buffer.byteLength(answer),historyChars:numberField(raw.history_chars),index:numberField(raw.msg_index),
        counts:{...counts,sinceLastTextMs:lastText===undefined?undefined:Math.round(performance.now()-lastText)}});
      if (!answer.trim()) throw classify('no_reply');
      if (isGenerationError(answer)) throw generationError();
      if (Buffer.byteLength(answer) > textLimit) throw new DesktopError('DESKTOP_REPLY_SIZE', 'Ответ Arena Desktop слишком большой. Ход не применён.');
      return answer;
    }
  }
  const cancelOnAbort=()=>{void reader.cancel(active?.signal.reason).catch(()=>undefined);};
  active?.signal.addEventListener('abort',cancelOnAbort,{once:true});
  try {
    active?.signal.throwIfAborted();
    for (;;) {
      const { value, done } = await reader.read();
      active?.signal.throwIfAborted();
      const now=performance.now();
      counts.longestGapMs=Math.max(counts.longestGapMs,Math.round(now-lastChunk));
      lastChunk=now;
      if (done) { buffer += utf8.decode(); break; }
      bytes += value.byteLength;
      if (bytes > 4 * limit) throw new DesktopError('DESKTOP_REPLY_SIZE', 'Поток ответа Arena Desktop слишком большой. Ход не применён.');
      buffer += utf8.decode(value, { stream: true });
      for (;;) {
        const boundary = /\r?\n\r?\n/.exec(buffer);
        if (!boundary) break;
        const answer = event(buffer.slice(0, boundary.index));
        buffer = buffer.slice(boundary.index + boundary[0].length);
        if (answer !== undefined) return answer;
      }
      if(now-lastReport>=10000) {
        trace({kind:'stream_progress',bytes,counts:{...counts}});
        lastReport=now;
      }
    }
    const answer = event(buffer);
    if (answer !== undefined) return answer;
    trace({kind:'stream_end',bytes,counts:{...counts},code:'NO_DONE'});
    if (awaiting) throw classify(awaiting);
    throw classify('no_reply');
  } finally {
    active?.signal.removeEventListener('abort',cancelOnAbort);
    void reader.cancel().catch(() => undefined); reader.releaseLock();
  }
}

const chatMetaSchema = z.object({id:z.string(),eval_id:z.string().min(1).max(120).nullable().optional(),
  message_count:z.number().int().nonnegative().max(100000),mode:z.string(),modality:z.string()});
export type ChatReceipt = { epoch: number; evalId: string; count: number };

/** v1.6.0 local UI contract. No account cookies, remote routes or redirects. */
export class ArenaDesktop {
  private token?: string;
  private epoch=0;
  private readonly base: string;
  constructor(port: number, private readonly request: typeof fetch = fetch, private readonly deadlines: DesktopDeadlines = desktopDeadlines) {
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Некорректный AI_ARENA_DESKTOP_PORT.');
    this.base = 'http://127.0.0.1:' + port;
  }
  private async call(path: string, init: RequestInit) {
    try {
      return await this.request(this.base + path, { ...init, redirect: 'error', cache: 'no-store' });
    } catch {
      init.signal?.throwIfAborted();
      throw new DesktopError('DESKTOP_OFFLINE', 'Не удалось связаться с Arena Desktop на заданном локальном порту. Откройте его и проверьте ARENA_PORT.');
    }
  }
  private async bootstrap(signal: AbortSignal) {
    const response = await this.call('/', { signal });
    if (!response.ok || !/^text\/html\b/i.test(response.headers.get('content-type') ?? '')) throw compatible();
    const source = await bodyText(response);
    const token = /<meta\s+name="api-token"\s+content="([A-Za-z0-9_-]{43})"\s*\/?>/i.exec(source)?.[1];
    if (!token || !/<title>\s*Arena Desktop\s*<\/title>/i.test(source)) throw compatible();
    return token;
  }
  private async api(path: string, signal: AbortSignal, body?: object, trace?: MoveRequest['onTrace']) {
    if (!this.token) this.token = await this.bootstrap(signal);
    const response = await this.call(path, { signal, method: body ? 'POST' : 'GET',
      headers: { 'X-Arena-Token': this.token, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    trace?.({kind:'http_headers',status:response.status});
    if (!response.ok) {
      const error = asObject(await bodyText(response).then(JSON.parse).catch(() => null));
      if (response.status === 403 && (!error.code || error.code === 'unauthorized')) {
        this.token = undefined;
        this.epoch++;
        throw new DesktopError('DESKTOP_RECONNECT', 'Локальная сессия Arena Desktop изменилась. Повторите подключение или продолжите матч.');
      }
      if(response.status===429){
        const header=response.headers.get('retry-after');
        if(header){
          const seconds=/^\d+$/.test(header)?Number(header):Math.ceil((Date.parse(header)-Date.now())/1000);
          if(Number.isFinite(seconds)&&seconds>=0)error.wait=Math.max(rateNotice(error).retryAfterSeconds??0,seconds);
        }
      }
      throw classify(error.code, response.status,error);
    }
    return response;
  }
  private async json(path: string, signal: AbortSignal, body?: object): Promise<unknown> {
    const response = await this.api(path, signal, body);
    return await bodyText(response).then(JSON.parse).catch(() => { throw compatible(); });
  }
  async status(signal?: AbortSignal, refresh=false) {
    const check = timeout(signal, 35_000);
    // Only a harmless local status read can retry after a desktop relaunch.
    const snapshot = async () => desktopStatusSchema.safeParse(await this.json(refresh?'/api/status?refresh=1':'/api/status', check));
    const status = await snapshot().catch(error => {
      if (!(error instanceof DesktopError) || error.code !== 'DESKTOP_RECONNECT') throw error;
      return snapshot();
    });
    if (!status.success) throw compatible();
    return status.data;
  }
  async checkSession(signal?: AbortSignal, refresh=false) {
    const status = await this.status(signal,refresh);
    if (!status.desktop) throw new DesktopError('DESKTOP_WINDOW', 'Запустите Arena Desktop с окном WebView2. CLI без окна не может показать проверку человека.');
    if (status.engine.challenge) throw classify(status.engine.challenge);
    if (!status.engine.ready || status.offline || status.arena_unavailable) throw new DesktopError('DESKTOP_NOT_READY', 'Дождитесь загрузки arena.ai внутри Arena Desktop.');
    if (!status.authenticated) throw classify('auth');
    return status;
  }
  // Read local Desktop telemetry only. Upstream records evaluation bucket
  // headers on HTTP 200; its daily credits meter alone is not sufficient.
  async recentEvaluation(account:string,signal?:AbortSignal):Promise<number|undefined>{
    try{
      const raw=asObject(await this.json('/api/usage',timeout(signal,5000)));
      if(raw.current_account!==account)return undefined;
      const live=asObject(asObject(raw.live)[account]);
      const bucket=asObject(asObject(asObject(raw.buckets)[account]).evaluation);
      if(live.bucket!=='evaluation'||live.ts!==bucket.ts||live.remaining!==bucket.remaining)return undefined;
      if(live.modality!==undefined&&!['chat','text'].includes(String(live.modality).toLowerCase()))return undefined;
      if(typeof bucket.ts!=='number'||!Number.isFinite(bucket.ts)||typeof bucket.remaining!=='number'||!Number.isInteger(bucket.remaining)||bucket.remaining<=0)return undefined;
      const observed=Math.floor(bucket.ts*1000),now=Date.now();
      if(observed<=0||observed>now+1000||typeof bucket.reset!=='number'||!Number.isFinite(bucket.reset)||bucket.reset*1000<=now)return undefined;
      // Reject a newer or simultaneous 429 for this account. No email or
      // raw telemetry is returned, persisted, or sent to the browser.
      if(Array.isArray(raw.events)&&raw.events.some(value=>{
        const e=asObject(value);
        return (e.account===account||typeof live.email==='string'&&live.email.length>0&&e.account===live.email)&&typeof e.ts==='number'&&e.ts*1000+999>=observed;
      }))return undefined;
      return observed;
    }catch(e){signal?.throwIfAborted();void e;return undefined}
  }
  async catalogue(signal?: AbortSignal, force = false) {
    const data = await this.json('/api/models?mode=direct&modality=text' + (force ? '&force=1' : ''), timeout(signal, 45_000));
    const list = z.array(desktopModelSchema).max(512).safeParse(data);
    if (!list.success) throw compatible();
    if (!list.data.length) throw new DesktopError('DESKTOP_CATALOGUE', 'Arena Desktop вернул пустой каталог Direct / Text. Проверьте вход и подключение.');
    return [...new Map(list.data.map(model => [model.id, model])).values()];
  }
  private async checkMemory(signal: AbortSignal) {
    const memory = desktopMemorySchema.safeParse(await this.json('/api/memory', timeout(signal, 10_000)));
    if (!memory.success) throw compatible();
    if (memory.data.enabled && (memory.data.folder || memory.data.global?.trim())) {
      throw new DesktopError('DESKTOP_MEMORY', 'Отключите Memory в Arena Desktop или снимите рабочую папку и очистите глобальную память. Иначе клиент может добавить личный контекст к игровому пакету.');
    }
  }
  async context(chatId: string, signal: AbortSignal): Promise<ChatReceipt | null | undefined> {
    // /api/chats is read-only metadata. /api/chats/:id loads the entire
    // conversation and changes the Desktop's selected chat. Never use it here.
    try {
      const list=await this.json('/api/chats',timeout(signal,2000));
      if(!Array.isArray(list)) return undefined;
      const entry=list.find(value=>asObject(value).id===chatId);
      if(!entry) return null;
      const parsed=chatMetaSchema.safeParse(entry);
      if(!parsed.success) return undefined;
      const row=parsed.data;
      return row?.eval_id && row.mode==='direct' && row.modality==='text'
        ? {epoch:this.epoch,evalId:row.eval_id,count:row.message_count} : null;
    } catch { signal.throwIfAborted(); return undefined; }
  }
  async play(input: MoveRequest) {
    input.onTrace?.({kind:'memory_start'});
    await this.checkMemory(input.signal);
    input.onTrace?.({kind:'memory_ready'});
    const watch = watchDesktop(input.signal,this.deadlines);
    try {
      const prompt=input.preparePrompt?.()??input.prompt;
      input.signal.throwIfAborted();
      input.onTrace?.({kind:'chat_dispatch'});
      const response = await this.api('/api/chat', watch.signal, {
        chat_id: input.chatId, model_id: input.modelId, message: prompt, mode: 'direct', modality: 'text', tools: false,
      },input.onTrace);
      return await desktopReply(response, {...input,onChallenge:value=>{watch.challenge(value);input.onChallenge(value);}},watch);
    } catch (error) {
      input.signal.throwIfAborted();
      const expired=watch.expired();
      if(expired) {
        input.onTrace?.({kind:'desktop_deadline',code:expired.code,durationMs:expired.quietMs});
        watch.signal.throwIfAborted();
      }
      throw error;
    } finally { watch.close(); }
  }
  async showVerification(signal?: AbortSignal) {
    await this.json('/api/engine/show', timeout(signal, 5_000), {});
  }
  async stop(chatId: string) {
    await this.json('/api/stop', AbortSignal.timeout(4_000), { chat_id: chatId });
  }
}
