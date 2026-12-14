import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { engineProfile } from '../../../../packages/shared/src/engine-profiles.js';
import { runEngineTurn } from './engine-player.js';
import { apiProfile, effortKey, type ChatProfile } from '../../../../packages/shared/src/chat-profiles.js';
import { ChatApis } from '../transport/chat-api.js';
import { automaticTurnLimit } from '../../../../packages/core/src/chess-clock.js';
import { cacheReadyPacket } from '../../../../packages/protocol/src/performance.js';
import type { DesktopTrace, PacketKind, TraceInput, TraceStage } from '../../../../packages/shared/src/desktop-trace.js';
import { Arena, ArenaError } from './arena.js';
import { reportModel, startDesktopTrace, type TurnTrace } from './desktop-trace.js';
import { ArenaDesktop, DesktopError, type ChatReceipt, type DesktopChallenge } from '../transport/desktop.js';

type Phase = 'connecting' | 'human_turn' | 'thinking' | 'retrying' | 'challenge' | 'stopping' | 'paused' | 'completed';
export type DesktopRun = {
  matchId: string; phase: Phase; ticks: number; boardTick: number; model?: string;
  challenge?: DesktopChallenge; challengeId?: string; message?: string;
  stage?: TraceStage; stageAt?: string; transport?: DesktopTrace['transport']; revision?: number; traceId?: string; profile: 'classic' | 'fast';
};
export type AutoOptions = { profile?: DesktopRun['profile']; parallel?: boolean; apiConsent?: boolean };
type Job = { controller: AbortController; state: DesktopRun; promise?: Promise<void>; chatId?: string; stop?: Promise<void>;
  id: string; life?:TurnTrace; piece?: TurnTrace; context: Map<string,ChatReceipt>;
  usesDesktop: boolean; desktopHold?: {modelId?:string}; };
type Client = Pick<ArenaDesktop, 'checkSession' | 'catalogue' | 'context' | 'play' | 'showVerification' | 'stop'>;
type Match = ReturnType<Arena['match']>;
type Decision = NonNullable<ReturnType<Arena['currentDecision']>>;
const allowed = new Set(['SCHEDULED', 'IN_PROGRESS', 'PAUSED', 'ABORTED']);
const notEnabled = () => new ArenaError(503, 'DESKTOP_DISABLED', 'Для подключения задайте AI_ARENA_DESKTOP_PORT или используйте скрипт запуска с Arena Desktop.');
const digest = (text:string) => createHash('sha256').update(text).digest('hex');
const uuidSeed = (key:string) => {
  const h=digest(key);
  return h.slice(0,8)+'-'+h.slice(8,12)+'-8'+h.slice(13,16)+'-8'+h.slice(17,20)+'-'+h.slice(20,32);
};
const sameReceipt=(a:ChatReceipt|undefined|null,b:ChatReceipt|undefined|null) =>
  !!a && !!b && a.epoch===b.epoch && a.evalId===b.evalId && a.count===b.count;
const drift = () => new DesktopError('DESKTOP_CONTEXT', 'Непрерывность чата не подтверждена. Ход не принят и попытка не списана. Проверьте чат, прежде чем продолжать.');
const codeOf = (error:unknown) => error instanceof DesktopError || error instanceof ArenaError ? error.code : 'INTERNAL_ERROR';
const visibleStages = new Set<TraceStage>(['turn_start','status_start','status_ready','catalogue_start','catalogue_ready','chat_check','packet_selected',
  'memory_start','chat_dispatch','desktop_meta','pacing','challenge_open','challenge_done','desktop_retry','resume_wait','context_changed',
  'first_reasoning','first_text','stream_done','judge_start','arena_retry','context_fallback']);

export class Autoplay {
  readonly maxConcurrent=2;
  private running = new Map<string,Job>();
  private externalReserved=false;
  reserveExternal(){
    if(this.externalReserved||this.running.size||this.stepping.size)throw new ArenaError(409,'AUTO_BUSY','Сначала завершите или остановите текущие автоигры.');
    this.externalReserved=true;let released=false;
    return ()=>{if(!released){released=true;this.externalReserved=false;}};
  }
  private stepping=new Map<string,{controller:AbortController;promise:Promise<unknown>}>();
  private states = new Map<string,DesktopRun>();
  private last: DesktopRun | null = null;
  private revision = 0;
  private readonly listeners = new Set<(state: DesktopRun | null) => void>();
  constructor(private readonly arena: Arena, private readonly desktop: Client | undefined,
    private readonly onSubmit: (decisionId: string) => void = () => {}, private readonly saveTrace: (trace:DesktopTrace)=>void=()=>{}, private readonly apis=new ChatApis(),private readonly onDesktopSuccess:(account:string|null|undefined,sentAt:number)=>void=()=>{}) {}
  get enabled() { return this.desktopEnabled||this.apis.configured().length>0||this.arena.participants().some(p=>p.active&&p.engineId); }
  get desktopEnabled() { return Boolean(this.desktop); }
  apiProviders() {return this.apis.configured();}
  status(matchId?:string) { return matchId?this.states.get(matchId)??null:this.last; }
  list() { return [...this.states.values()].sort((a,b)=>b.ticks-a.ticks); }
  subscribe(listener: (state: DesktopRun | null) => void) {
    this.listeners.add(listener);
    listener(this.last);
    return () => { this.listeners.delete(listener); };
  }
  private publish(job: Job, change: Partial<DesktopRun>) {
    job.state = { ...job.state, ...change, ticks: ++this.revision };
    this.last = job.state;
    this.states.delete(job.state.matchId);
    this.states.set(job.state.matchId,job.state);
    if(this.states.size>40) {
      const old=[...this.states.keys()].find(key=>!this.running.has(key));
      if(old) this.states.delete(old);
    }
    for (const listener of this.listeners) listener(this.last);
  }
  private update(job: Job, change: Partial<DesktopRun>) {
    if (!job.controller.signal.aborted) this.publish(job, change);
  }
  private trace(job:Job, info:Pick<DesktopTrace,'kind'|'sessionId'|'decisionId'|'modelId'|'revision'|'game'|'contextMode'|'transport'>) {
    return startDesktopTrace({matchId:job.state.matchId,runId:job.id,profile:job.state.profile,...info},this.saveTrace,event=>{
      if(visibleStages.has(event.kind)) this.update(job,{stage:event.kind,stageAt:new Date().toISOString()});
    });
  }
  owns(matchId: string) { return this.running.has(matchId)||this.stepping.has(matchId); }
  async engineStep(key:string){
    this.assertManual(key);if(this.externalReserved||this.stepping.size+this.running.size>=this.maxConcurrent)throw new ArenaError(409,'ENGINE_BUSY','Все слоты автоигры заняты.');
    const turn=this.arena.engineTurn(key),controller=new AbortController();
    if(turn.clock&&!turn.clock.running)this.arena.startChessClock(key);
    const promise=runEngineTurn(this.arena,key,controller.signal);this.stepping.set(key,{controller,promise});
    try{const result=await promise;try{this.onSubmit(turn.decisionId);}catch{/* backup is separate */}return result;}
    finally{this.stepping.delete(key);}
  }
  assertManual(matchId: string) {
    if (this.owns(matchId)) throw new ArenaError(409, 'DESKTOP_RUNNING', 'Остановите автоигру перед ручным управлением этим матчем.');
  }
  private client() { if (!this.desktop) throw notEnabled(); return this.desktop; }
  async sync() {
    if (this.externalReserved || this.running.size || this.stepping.size) throw new ArenaError(409, 'DESKTOP_RUNNING', 'Сначала остановите автоигры.');
    const client = this.client();
    await client.checkSession();
    return this.arena.importDesktopModels(await client.catalogue(undefined, true));
  }
  async showVerification() {
    if (!this.list().some(run=>!!run.challenge)) throw new ArenaError(409, 'DESKTOP_NO_CHALLENGE', 'Нет активной проверки человека для автоигры.');
    await this.client().showVerification();
  }
  private checkMatch(match: Match) {
    if (!allowed.has(match.status) || match.tournament.status !== 'ACTIVE' || match.session?.status === 'QUARANTINED' || match.incidentPending) {
      throw new ArenaError(409, 'DESKTOP_MATCH', 'Автоигра доступна только в активном турнире, в незавершённом матче без инцидента.');
    }
    if (match.participants.length !== 2 || match.participants.some(person => person.participantType !== 'human' && !person.desktopModelId && !apiProfile(person) && !engineProfile(person))) {
      throw new ArenaError(422, 'AUTO_MODELS', 'Для автоигры каждый ИИ должен иметь профиль API или Arena Desktop. Веб-профили используют ручной ввод.');
    }
    if (match.tournament.fairness.timingMode === 'ON') {
      throw new ArenaError(422, 'DESKTOP_TIMER', 'Автоигра не использует операторский таймер. Выберите регламент без ручного таймера.');
    }
  }
  start(key:string, options:AutoOptions={}) {
    if(this.externalReserved)throw new ArenaError(409,'CUBE_RACE_RUNNING','Сначала завершите гонку кубиков.');
    if(this.owns(key)) throw new ArenaError(409,'DESKTOP_RUNNING','Автоигра уже запущена на этом матче.');
    if(this.running.size+this.stepping.size >= this.maxConcurrent || (this.running.size+this.stepping.size) && !options.parallel)
      throw new ArenaError(409,'DESKTOP_RUNNING','Для второго матча включите параллельный запуск. Одновременно доступны не более двух матчей.');
    const match=this.arena.match(key,false);
    this.checkMatch(match);
    const usesDesktop=match.participants.some(person=>!!person.desktopModelId);
    if(usesDesktop) {
      this.client();
      if([...this.running.values()].some(job=>!!job.state.challenge))
        throw new ArenaError(409,'DESKTOP_WAIT','Дождитесь завершения проверки в Arena Desktop.');
    }
    const profiles=match.participants.flatMap(person=>apiProfile(person)??[]);
    if(profiles.length && !options.apiConsent)
      throw new ArenaError(422,'API_CONSENT','Подтвердите использование внешнего API с отдельным пользовательским ключом.');
    for(const profile of profiles) this.apis.verify(profile);
    const job:Job={ id:randomUUID(), controller:new AbortController(), context:new Map(), usesDesktop, state: {
      matchId:key,phase:'connecting',ticks:0,boardTick:0,profile:options.profile??'classic',
    }};
    this.running.set(key,job);
    this.publish(job,{});
    job.promise=this.run(job);
    return job.state;
  }
  stop(key:string) {
    this.stepping.get(key)?.controller.abort();
    const job=this.running.get(key);
    if(!job) return this.status(key);
    if(!job.controller.signal.aborted) {
      (job.piece??job.life)?.add({kind:'stop_requested'});
      this.publish(job,{phase:'stopping',challenge:undefined,challengeId:undefined});
      job.controller.abort();
      if(job.chatId) job.stop=this.client().stop(job.chatId)
        .then(()=>job.piece?.add({kind:'desktop_stop',code:'OK'}),()=>job.piece?.add({kind:'desktop_stop',code:'STOP_UNCONFIRMED'}));
    }
    return job.state;
  }
  async close() {
    const steps=[...this.stepping.values()];for(const step of steps)step.controller.abort();
    await Promise.allSettled(steps.map(step=>step.promise));
    const jobs=[...this.running.values()];
    for(const job of jobs) this.stop(job.state.matchId);
    await Promise.allSettled(jobs.map(job=>job.promise));
  }
  private async playProvider(job:Job,match:Match,decision:Decision,profile:ChatProfile,name:string,signal:AbortSignal) {
    const session=match.session!;
    const trace=this.trace(job,{kind:'move',sessionId:session.id,decisionId:decision.id,
      modelId:reportModel(profile.id),revision:decision.revision,game:session.game,contextMode:decision.contextMode,transport:'official_chat_api'});
    job.piece=trace;
    this.update(job,{phase:'thinking',model:name+' · '+profile.platform,transport:'official_chat_api',message:undefined,traceId:trace.id,revision:decision.revision});
    trace.add({kind:'turn_start',index:decision.attempts});
    const fresh=session.chessClock?.control.mode==='per_move'&&this.arena.qualityRetryUsed(session.id,decision.revision);
    const history=decision.contextMode==='STATELESS_TURN'||fresh?[]:this.arena.apiHistory(session.id,decision.actor,profile.id);
    const full=decision.correction??decision.packet.text;
    const fast=job.state.profile==='fast'&&!decision.correction;
    const shortened=fast&&history.length>0&&!!decision.packet.continuation;
    const source=shortened ? decision.packet.continuation! : full;
    const prompt=this.arena.freshClockPacket(decision.id,fast ? cacheReadyPacket(source,session.game==='chess'):source,true);
    const kind:PacketKind=decision.correction?'correction':shortened?'fast_continuation':fast?'fast_full':'full';
    const sentHash=digest(prompt);
    trace.add({kind:'packet_selected',packet:kind,sha256:sentHash,bytes:Buffer.byteLength(prompt),baselineBytes:Buffer.byteLength(full),request:1});
    const raw=await this.apis.play(profile,prompt,history,signal,event=>trace.add({...event,request:1}));
    signal.throwIfAborted();
    trace.add({kind:'judge_start'});
    const outcome=this.arena.submit(decision.id,{clientRequestId:randomUUID(),rawResponse:raw,
      expectedRevision:decision.revision,actor:decision.actor,matchId:match.id},
      {profileId:profile.id,apiModel:profile.apiModel!,prompt,sentKind:kind,sentHash,onTiming:trace.add});
    trace.add({kind:'judge_done',code:outcome.code,index:outcome.remaining});
    try {this.onSubmit(decision.id);} catch { /* backup is separate from judgement */ }
    trace.finish(outcome.accepted?'accepted':'rejected');
    job.piece=undefined;
    if(!outcome.accepted&&!['FORMAT_ERROR','SCHEMA_ERROR','ILLEGAL_ACTION'].includes(outcome.code)) {
      throw new ArenaError(409,outcome.code,'Ответ API не относится к ожидаемому ходу. Позиция сохранена.');
    }
  }
  private async run(job:Job) {
    const client=this.desktop;
    const key=job.state.matchId, signal=job.controller.signal;
    const life=this.trace(job,{kind:'run'});
    job.life=life;
    let final:'completed'|'paused'|'stopped'='paused';
    let activeDesktopModelId: string | undefined;
    let recoveryEpoch=0;
    const checkSession=async(trace:TurnTrace, refresh=false,requestSignal=signal)=>{
      trace.add({kind:'status_start'});
      const status=await this.client().checkSession(requestSignal,refresh);
      trace.add({kind:'status_ready'});
      return status;
    };
    try {
      let match=this.arena.match(key,false);
      this.checkMatch(match);
      let account:string|null|undefined;
      if(match.participants.some(person=>person.desktopModelId)) {
        account=(await checkSession(life,true)).current_account_id;
        life.add({kind:'catalogue_start'});
        const available=new Set((await this.client().catalogue(signal)).map(model=>model.id));
        life.add({kind:'catalogue_ready',index:available.size});
        if(match.participants.some(person=>person.desktopModelId&&!available.has(person.desktopModelId))) {
          throw new DesktopError('DESKTOP_MODEL','Один из участников недоступен в текущем каталоге Direct / Text.');
        }
      }
      signal.throwIfAborted();
      match=this.arena.match(key,false);
      if(!['COMPLETED','FORFEITED'].includes(match.status))this.checkMatch(match);
      if(match.status==='PAUSED') match=this.arena.matchStatus(key,true);
      for(;;) {
        signal.throwIfAborted();
        if(['COMPLETED','FORFEITED'].includes(match.status)) {
          final='completed';
          this.publish(job,{phase:'completed',model:undefined,challenge:undefined,challengeId:undefined,stage:undefined,
            message:'Серия завершена.',boardTick:job.state.boardTick+1});
          return;
        }
        activeDesktopModelId=undefined;
        this.checkMatch(match);
        if(['SCHEDULED','ABORTED'].includes(match.status)||match.session?.status==='COMPLETED') {
          match=this.arena.startMatch(key);
          life.add({kind:'game_ready',index:match.session?.gameIndex});
          job.context.clear();
          this.update(job,{boardTick:job.state.boardTick+1});
        }
        if(match.session?.chessClock&&!match.session.chessClock.running)match=this.arena.startChessClock(key);
        // Refresh before reading the open decision; the watchdog may have
        // adjudicated a flag during the preceding connection/transport step.
        if(match.session?.chessClock)this.arena.expireChessClock(key);
        const checked=this.arena.match(key,false);
        if(checked.session?.status==='COMPLETED'){match=checked;continue;}
        if(checked.status==='PAUSED'&&checked.session?.chessClock?.control.mode==='per_move')throw new ArenaError(409,'CHESS_MOVE_TIMEOUT','Лимит хода истёк. Позиция сохранена без поражения; продолжите партию.');
        match=checked;
        const decision=this.arena.currentDecision(key);
        if(!decision || match.status!=='IN_PROGRESS' || !match.session) throw new ArenaError(409,'DESKTOP_DECISION','Нет открытого решения для автоигры.');
        const player=match.participants.find(person=>person.entrantId===decision.actor)!;
        if (player.participantType === 'human') {
          if (job.state.phase !== 'human_turn' || job.state.revision !== decision.revision) {
            this.update(job,{phase:'human_turn',model:undefined,transport:undefined,stage:undefined,revision:decision.revision,
              message:'Ваш ход. Модель ждёт.',boardTick:job.state.boardTick+1});
          }
          await wait(250, undefined, {signal});
          const next = this.arena.match(key,false);
          if (next.session?.id !== match.session.id || next.session?.revision !== match.session.revision || next.status !== match.status) {
            this.update(job,{boardTick:job.state.boardTick+1});
          }
          match = next;
          continue;
        }
        const clock=match.session.chessClock,sessionId=match.session.id;
        const turnController=clock?new AbortController():undefined;
        const cap=clock?automaticTurnLimit(clock.control)*1000:0;
        // Monitor the authoritative bank, not a browser countdown or a fixed
        // deadline: human verification explicitly freezes both clocks.
        const monitor=clock&&turnController?setInterval(()=>{
          try{
            const current=this.arena.chessClockSnapshot(sessionId);if(!current)return;
            const remaining=current.remainingMs[clock.activeSeat];
            if(remaining<=0)turnController.abort(new Error('CHESS_FLAG_FALL'));
            else if(current.running&&cap&&clock.remainingMs[clock.activeSeat]-remaining>=cap)turnController.abort(new Error('CHESS_MODEL_BUDGET'));
          }catch(error){turnController.abort(error);}
        },100):undefined;
        monitor?.unref();
        const turnSignal=turnController?AbortSignal.any([signal,turnController.signal]):signal;
        try {
        const signal=turnSignal;
        if(engineProfile(player)){
          this.update(job,{phase:'thinking',model:player.displayName,message:undefined,revision:decision.revision});
          await runEngineTurn(this.arena,key,signal);
          try{this.onSubmit(decision.id);}catch{/* backup is separate */}
          match=this.arena.match(key,false);this.update(job,{boardTick:job.state.boardTick+1});
          await wait(150,undefined,{signal});continue;
        }
        const profile=apiProfile(player);
        if(profile) {
          if(!player.effort||effortKey(player.effort)!==effortKey(profile.effort))
            throw new ArenaError(422,'API_EFFORT','Effort профиля отличается от регистрации. Ход не отправлен.');
          await this.playProvider(job,match,decision,profile,player.displayName,signal);
          match=this.arena.match(key,false);
          this.update(job,{boardTick:job.state.boardTick+1});
          continue;
        }
        const desktop=this.client();
        const modelId=player.desktopModelId!;
        activeDesktopModelId=modelId;
        // A new operator start/resume owns fresh chats, even if Desktop still
        // returns the same account id after a restart or partial response.
        // Within that run keep the per-player/per-game isolation unchanged.
        const chatId=uuidSeed(['ai-arena-direct-v2',job.id,match.session.id,player.entrantId,modelId,account??'',decision.contextMode,
          decision.contextMode==='STATELESS_TURN'?decision.id:'',...(recoveryEpoch?[String(recoveryEpoch)]:[])].join('/'));
        const trace=this.trace(job,{kind:'move',sessionId:match.session.id,decisionId:decision.id,modelId:reportModel(modelId),
          revision:decision.revision,game:match.session.game,contextMode:decision.contextMode,transport:'arena_desktop'});
        job.piece=trace;
        this.update(job,{phase:'thinking',model:player.displayName,transport:'arena_desktop',message:undefined,challenge:undefined,challengeId:undefined,
          traceId:trace.id,revision:decision.revision});
        trace.add({kind:'turn_start',index:decision.attempts});
        const guard=async()=>{
          const status=await checkSession(trace,false,signal);
          if(account!==status.current_account_id) throw new DesktopError('DESKTOP_ACCOUNT_CHANGED',
            'Аккаунт Arena Desktop изменился. Ответ не принят. Когда вход завершится, продолжите автоигру в новом чате с того же хода.');
        };
        await guard();
        signal.throwIfAborted();
        const fast = job.state.profile==='fast';
        const persistent = decision.contextMode==='PERSISTENT_CHAT';
        const eligible = fast && decision.contextMode!=='STATELESS_TURN';
        const expected=job.context.get(chatId);
        let requestNo=0;
        const readContext=async(phase:'BEFORE'|'AFTER')=>{
          trace.add({kind:'chat_check',code:phase,request:requestNo||1});
          const info=await desktop.context(chatId,signal);
          trace.add({kind:'chat_checked',code:phase,index:info?.count,note:info?'chat_verified':'no_chat_metadata',request:requestNo||1});
          return info;
        };
        const before=eligible && expected ? await readContext('BEFORE') : undefined;
        if(expected && before!==undefined && !sameReceipt(before,expected)) {
          job.context.delete(chatId);
          trace.add({kind:'context_changed',note:'chat_replaced'});
          if(persistent) throw drift();
        }
        let short=eligible && !!decision.packet.continuation && !decision.correction && sameReceipt(before,expected);
        let retryGeneration=false, retryContext=false;
        let raw:string, sentKind:PacketKind, sentHash='',sentAt=0;
        let receipt:ChatReceipt|null|undefined;
        for(;;) {
          requestNo++;
          let contextRenewed=false;
          let desktopRetried=false;
          let reportedIndex:number|undefined;
          const unoptimized=short ? decision.packet.continuation! : decision.correction ?? decision.packet.text;
          const optimized=fast&&!decision.correction?cacheReadyPacket(unoptimized,match.session.game==='chess'):unoptimized;
          const base=decision.correction??decision.packet.text;
          sentKind=decision.correction?'correction':short?'fast_continuation':fast&&optimized!==unoptimized?'fast_full':'full';
          const refreshPrompt=()=>{
            const prompt=this.arena.freshClockPacket(decision.id,optimized,true);
            sentHash=digest(prompt);
            trace.add({kind:'packet_selected',packet:sentKind,sha256:sentHash,bytes:Buffer.byteLength(prompt),baselineBytes:Buffer.byteLength(base),note:fast?'cache_unknown':undefined,request:requestNo});
            return prompt;
          };
          const prompt=clock?optimized:refreshPrompt();
          // Initialize the hash for the type checker; a timed dispatch replaces
          // it with the actual fresh text after the local memory check.
          if(clock)sentHash=digest(prompt);
          if(job.desktopHold && (!job.desktopHold.modelId || job.desktopHold.modelId===modelId))
            throw new DesktopError('DESKTOP_SHARED_PAUSE','Пауза из-за лимита Arena Desktop в другом матче. Этот ход не отправлялся.');
          try {
            raw=await desktop.play({
              chatId,modelId,prompt,signal,...(clock?{preparePrompt:refreshPrompt}:{}),
              onTrace: (event:TraceInput)=>{
                if(event.kind==='chat_dispatch'){job.chatId=chatId;sentAt=Date.now();}
                if(event.kind==='context_changed') contextRenewed=true;
                if(event.kind==='desktop_retry') desktopRetried=true;
                if(event.kind==='stream_done') reportedIndex=event.index;
                trace.add({...event,request:requestNo});
              },
              onChallenge: challenge=>{
                if(challenge) {
                  if(job.state.phase==='challenge'&&job.state.challenge===challenge) return;
                  if(clock&&!signal.aborted)this.arena.chessVerification(key,true);
                  this.update(job,{phase:'challenge',challenge,challengeId:randomUUID(),
                    message:'Подтвердите проверку человека в окне Arena Desktop. Ход подождёт.'});
                } else {
                  if(clock&&!signal.aborted)this.arena.chessVerification(key,false);
                  this.update(job,{phase:'thinking',challenge:undefined,challengeId:undefined,message:undefined});
                }
              },
            });
          } catch(error) {
            if(signal.aborted || codeOf(error)!=='DESKTOP_GENERATION') throw error;
            job.chatId=undefined;
            if(desktopRetried) throw new DesktopError('DESKTOP_GENERATION',
              'Arena Desktop уже повторил запрос и не получил ответ. Дополнительный повтор не отправлен. Можно продолжить с того же хода.');
            if(retryGeneration) throw new DesktopError('DESKTOP_GENERATION','Arena дважды не сгенерировала ответ. Позиция и попытки сохранены. Когда будете готовы, продолжите автоигру.');
            retryGeneration=true;
            trace.add({kind:'arena_retry',code:'DESKTOP_GENERATION',request:requestNo});
            this.update(job,{phase:'retrying',message:'Сбой генерации. Повторяем этот же ход один раз, без штрафа.',challenge:undefined,challengeId:undefined});
            await wait(1100,undefined,{signal});
            await guard();
            short=false;
            this.update(job,{phase:'thinking',message:'Повтор запроса после сбоя генерации.'});
            continue;
          }
          signal.throwIfAborted();
          job.chatId=undefined;
          receipt=eligible?await readContext('AFTER'):undefined;
          const receiptMatches=!!receipt && (reportedIndex===undefined||receipt.count===reportedIndex+1);
          const sameRemote=!!receipt && !!before && receipt.epoch===before.epoch && receipt.evalId===before.evalId;
          if(short && (contextRenewed || !sameRemote || !receiptMatches || receipt!.count!==before!.count+2)) {
            job.context.delete(chatId);
            trace.add({kind:'context_fallback',note:contextRenewed?'context_renewed':'order_unconfirmed',request:requestNo});
            if(persistent || retryContext || (!contextRenewed && !receipt)) throw drift();
            retryContext=true;
            short=false;
            await guard();
            continue;
          }
          if(persistent && (contextRenewed || (before && receipt && !sameRemote))) throw drift();
          if(!receiptMatches) receipt=undefined;
          break;
        }
        // A finished stream is not sufficient if its account changed while
        // it was in flight. Check again before handing the output to the judge.
        await guard();
        signal.throwIfAborted();
        if(sentAt)try{this.onDesktopSuccess(account,sentAt)}catch{/* diagnostics must not invalidate a valid move */}
        trace.add({kind:'judge_start'});
        const outcome=this.arena.submit(decision.id,{clientRequestId:randomUUID(),rawResponse:raw,
          expectedRevision:decision.revision,actor:decision.actor,matchId:key},{modelId,chatId,sentKind,sentHash,onTiming:trace.add});
        trace.add({kind:'judge_done',code:outcome.code,index:outcome.remaining});
        try { this.onSubmit(decision.id); } catch { /* backup scheduling must not invalidate a completed move */ }
        if(!outcome.accepted && !['FORMAT_ERROR','SCHEMA_ERROR','ILLEGAL_ACTION'].includes(outcome.code)) {
          trace.finish('rejected'); job.piece=undefined;
          throw new ArenaError(409,outcome.code,'Ответ не привязан к ожидаемому решению или обработка остановилась. Ход не применён.');
        }
        if(outcome.accepted && receipt) job.context.set(chatId,receipt);
        else job.context.delete(chatId);
        match=this.arena.match(key,false);
        trace.add({kind:'refresh_done',index:match.session?.revision});
        trace.finish(outcome.accepted?'accepted':'rejected');
        job.piece=undefined;
        this.update(job,{boardTick:job.state.boardTick+1});
        } catch(error) {
          if(clock&&!signal.aborted){
            this.arena.expireChessClock(key);
            const current=this.arena.match(key,false),result=current.session?.result;
            if(clock.control.mode==='per_move'&&current.status==='PAUSED'&&current.session?.id===sessionId&&current.session.chessClock?.remainingMs[clock.activeSeat]===0){
              let stopped=true;
              if(job.chatId&&client){try{await client.stop(job.chatId);job.piece?.add({kind:'desktop_stop',code:'OK'});}catch{stopped=false;job.piece?.add({kind:'desktop_stop',code:'STOP_UNCONFIRMED'});}}
              job.chatId=undefined;job.context.clear();
              job.piece?.add({kind:'run_close',code:'CHESS_MOVE_TIMEOUT'});job.piece?.finish('paused');job.piece=undefined;
              if(stopped&&!signal.aborted&&this.arena.retryQualityClock(key,sessionId,decision.revision)){
                recoveryEpoch++;match=this.arena.match(key,false);
                this.update(job,{phase:'retrying',challenge:undefined,challengeId:undefined,stage:undefined,message:'Лимит хода истёк. Повторяем один раз в новом чате без поражения.',boardTick:job.state.boardTick+1});
                continue;
              }
              throw new ArenaError(409,'CHESS_MOVE_TIMEOUT',stopped?'Лимит хода истёк; автоматический повтор исчерпан. Позиция сохранена без поражения. Продолжите вручную.':'Не удалось подтвердить остановку запроса. Позиция сохранена; проверьте Arena Desktop.');
            }
            if(current.session?.id===match.session?.id&&result&&result.status!=='ongoing'&&['CHESS_FLAG_FALL','CHESS_FLAG_DRAW'].includes(result.reasonCode)){
              if(job.chatId&&client){try{await client.stop(job.chatId);}catch{/* late remote result must never be accepted */}}
              job.chatId=undefined;job.context.clear();job.piece?.add({kind:'run_close',code:'CHESS_FLAG_FALL'});job.piece?.finish('rejected');job.piece=undefined;
              match=current;
              this.update(job,{phase:'thinking',challenge:undefined,challengeId:undefined,stage:undefined,model:undefined,message:'Время игрока истекло.',boardTick:job.state.boardTick+1});
              continue;
            }
            if(turnController?.signal.aborted&&turnController.signal.reason instanceof Error&&turnController.signal.reason.message==='CHESS_MODEL_BUDGET'){
              if(current.status==='IN_PROGRESS'&&current.session?.status==='IN_PROGRESS')this.arena.matchStatus(key,false);
              throw new ArenaError(409,'CHESS_MODEL_BUDGET','Модель превысила транспортный предел ожидания. Запрос остановлен; оставшийся шахматный банк сохранён. Продолжите автоигру с той же позиции.');
            }
          }
          throw error;
        } finally {if(monitor)clearInterval(monitor);}
      }
    } catch(error) {
      const code=codeOf(error);
      if(!signal.aborted && code==='DESKTOP_RATE_LIMIT' && activeDesktopModelId) {
        const modelId=error instanceof DesktopError && error.rate?.rateScope==='model'?activeDesktopModelId:undefined;
        for(const other of this.running.values()) {
          if(other===job || !other.usesDesktop) continue;
          const held=other.desktopHold;
          other.desktopHold={modelId:held && held.modelId!==modelId?undefined:modelId};
        }
      }
      if(client&&job.chatId&&!job.stop&&!['DESKTOP_BUSY','DESKTOP_MODEL','DESKTOP_RATE_LIMIT'].includes(code)&&
        !(error instanceof DesktopError&&error.challenge)) {
        job.stop=client.stop(job.chatId)
          .then(()=>job.piece?.add({kind:'desktop_stop',code:'OK'}),()=>job.piece?.add({kind:'desktop_stop',code:'STOP_UNCONFIRMED'}));
      }
      await job.stop;
      try {
        const match=this.arena.match(key,false);
        if(match.status==='IN_PROGRESS'&&match.session?.status!=='QUARANTINED') this.arena.matchStatus(key,false);
      } catch { /* A concurrently removed or paused tournament has no live turn to pause. */ }
      final=signal.aborted?'stopped':'paused';
      job.piece?.add({kind:'run_close',code:signal.aborted?'OPERATOR_STOP':code});
      job.piece?.finish(final);
      const challenge=error instanceof DesktopError&&!signal.aborted?error.challenge:undefined;
      this.publish(job,{phase:'paused',challenge,challengeId:challenge?job.state.challengeId??randomUUID():undefined,
        stage:undefined,boardTick:job.state.boardTick+1,message:signal.aborted?'Автоигра остановлена. Принятые ходы сохранены.':
          error instanceof DesktopError || error instanceof ArenaError ? error.message :
            'Не удалось получить ход от Arena Desktop. Принятые ходы сохранены. Проверьте соединение и продолжите.'});
      life.add({kind:'run_close',code:signal.aborted?'OPERATOR_STOP':code});
    } finally {
      if(final==='completed') life.add({kind:'run_close',code:'OK'});
      life.finish(final);
      this.running.delete(key);
    }
  }
}
