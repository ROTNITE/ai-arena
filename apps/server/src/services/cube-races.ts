import {createHash,randomUUID} from 'node:crypto';
import {ArenaError,type Arena} from './arena.js';
import type {Store} from '../db/store.js';
import type {ArenaDesktop} from '../transport/desktop.js';
import {CubePacing,cubeRate,createCubeCooldowns,rememberCubeCooldown,cubeRateScope,activeCubeCooldown,CubeCooldownError} from './cube-pacing.js';
import type {TraceInput} from '../../../../packages/shared/src/desktop-trace.js';
import type {ChatApis} from '../transport/chat-api.js';
import {apiProfile} from '../../../../packages/shared/src/chat-profiles.js';
import {modelIdentity} from '../../../../packages/shared/src/model.js';
import {cubeConfigSchema,cubeRulesVersion,cubeFastRulesVersion,cubeSoloRulesVersion,cubeBatchLimit,cubeFastPrompt,cubeSoloPrompt,parseFastCubeReply,cubeScramble,cubeFromMoves,cubeFromBoard,cubePrompt,parseCubeReply,cubeMaxMoves,cubeMaxRequests,cubeStandings,type CubeRace,type CubeRound,type CubeLane,type CubeEntrant,type CubeLanePhase,type CubeStartCooldown} from '../../../../packages/core/src/cube-race.js';

type Job={race:CubeRace;controller:AbortController;promise:Promise<void>;release:()=>void;stopRequested:boolean;resume:boolean;clock?:{lane:CubeLane;base:number;start:number}};
const active=(race:CubeRace)=>race.status==='running'||race.status==='preparing';
const code=(e:unknown)=>typeof e==='object'&&e!==null&&'code' in e&&typeof e.code==='string'?e.code:'TRANSPORT_ERROR';
const apiFor=(entrant:CubeEntrant)=>apiProfile({chatProfileId:entrant.profileId});
export class CubeRaces{
 private job?:Job;
 private readonly cooldowns=createCubeCooldowns();
 private readonly clearedThrough=new Map<string,number>();
 private readonly supported:boolean;
 constructor(private readonly store:Store,private readonly arena:Arena,private readonly desktop:ArenaDesktop|undefined,private readonly apis:ChatApis,private readonly reserve:()=>()=>void){
  this.supported=Number(store.db.prepare('PRAGMA user_version').get()?.user_version)>=7;
  if(this.supported){
   const now=Date.now();
   try{
    const saved=JSON.parse(store.get<{value:string}>("SELECT value FROM settings WHERE key='cube-account-revalidation'")?.value??'{}') as Record<string,unknown>;
    for(const [key,ts] of Object.entries(saved))if((key==='legacy'||/^[a-f0-9]{64}$/.test(key))&&typeof ts==='number'&&Number.isSafeInteger(ts)&&ts>0&&ts<=now+1000)this.clearedThrough.set(key,ts);
   }catch{/* malformed optional diagnostic metadata is not evidence */}
   // Persisted diagnostics already contain the provider's earliest retry
   // time. Restore only live cooldowns, without loading full cube snapshots.
   const saved=store.all<{modelId:string;scope:unknown;until:number;observedAt:number;accountKey:string|null}>(`
    SELECT json_extract(e.value,'$.modelId') AS modelId,
           json_extract(l.value,'$.rateScope') AS scope,
           json_extract(l.value,'$.rateUntil') AS until,
           coalesce(json_extract(l.value,'$.rateObservedAt'),json_extract(r.value,'$.finishedAt'),json_extract(r.value,'$.startedAt'),c.created_at) AS observedAt,
           json_extract(l.value,'$.rateAccountKey') AS accountKey
    FROM cube_races c, json_each(c.payload,'$.rounds') r,
         json_each(r.value,'$.lanes') l, json_each(c.payload,'$.entrants') e
    WHERE c.created_at>=? AND json_type(l.value,'$.rateUntil')='integer'
      AND json_extract(l.value,'$.rateUntil')>?
      AND json_type(e.value,'$.modelId')='text'
      AND json_extract(e.value,'$.id')=json_extract(l.value,'$.participantId')
   `,now-7*86400000,now);
   for(const entry of saved){
    const scope=cubeRateScope(entry.scope),accountKey=entry.accountKey??undefined;
    if(scope==='account'&&(this.clearedThrough.get(accountKey??'legacy')??0)>entry.observedAt)continue;
    rememberCubeCooldown(this.cooldowns,entry.modelId,scope,entry.until,entry.observedAt,accountKey);
   }
  }
  if(this.supported)for(const row of store.all<{payload:string}>("SELECT payload FROM cube_races WHERE status IN ('running','preparing')")){
   const race=JSON.parse(row.payload) as CubeRace;race.status='interrupted';race.errorCode='SERVER_RESTART';
   for(const round of race.rounds){for(const lane of round.lanes)if(lane.status==='solving'||lane.status==='waiting'){lane.status='cancelled';lane.phase='done';delete lane.activeSince;delete lane.retryAt;delete lane.elapsedSince;}if(round.startedAt&&!round.finishedAt)round.finishedAt=Date.now();}
   this.save(race);
  }
 }
 private ensure(){if(!this.supported)throw new ArenaError(503,'CUBE_SCHEMA','Обновите базу данных для гонок кубиков.');}
 private read(id:string):CubeRace{
  this.ensure();const row=this.store.get<{payload:string}>('SELECT payload FROM cube_races WHERE id=?',id);
  if(!row)throw new ArenaError(404,'CUBE_NOT_FOUND','Гонка не найдена.');
  return JSON.parse(row.payload) as CubeRace;
 }
 private save(race:CubeRace){
  if(this.job?.race===race&&this.job.clock){const {lane,base,start}=this.job.clock;lane.elapsedMs=Math.max(lane.elapsedMs??0,Math.floor(base+performance.now()-start));lane.elapsedSince=Date.now();}
  this.store.run('INSERT INTO cube_races(id,created_at,status,payload) VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE SET status=excluded.status,payload=excluded.payload',race.id,race.createdAt,race.status,JSON.stringify(race))}
 private accountKey(account:string|null|undefined){return account?createHash('sha256').update(account).digest('hex'):undefined}
 // A real successful later text request is evidence, not permission to
 // ignore an active 429. Never clear model, daily, modality or unknown limits.
 noteDesktopSuccess(account:string|null|undefined,sentAt:number):boolean{
  const current=this.cooldowns.account,key=this.accountKey(account);
  if(this.job||!current||!key||current.accountKey&&current.accountKey!==key||!Number.isSafeInteger(sentAt)||sentAt<=current.observedAt||sentAt>Date.now()+1000)return false;
  const entry=current.accountKey??'legacy';
  const next=new Map(this.clearedThrough);
  next.set(entry,Math.max(next.get(entry)??0,sentAt));
  this.store.run("INSERT INTO settings VALUES ('cube-account-revalidation',?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at",JSON.stringify(Object.fromEntries(next)),new Date().toISOString());
  this.clearedThrough.set(entry,next.get(entry)!);
  delete this.cooldowns.account;
  return true;
 }
 async refreshLimits(id:string){
  const race=this.read(id),current=this.cooldowns.account;
  if((race.status!=='draft'&&!this.resumable(race))||this.job||!current||current.until<=Date.now()||!this.desktop||!race.entrants.some(e=>e.modelId))return this.view(race);
  const signal=AbortSignal.timeout(10000);
  try{
   const account=(await this.desktop.checkSession(signal)).current_account_id;
   if(account){
    const evidence=await this.desktop.recentEvaluation(account,signal);
    if(evidence!==undefined&&(await this.desktop.checkSession(signal)).current_account_id===account&&!this.job&&this.cooldowns.account===current)this.noteDesktopSuccess(account,evidence);
   }
  }catch{/* An unsupported or unavailable status endpoint never clears a block. */}
  return this.get(id);
 }
 private resumable(race:CubeRace){return race.settings?.mode==='solo'&&['interrupted','cancelled'].includes(race.status)&&race.rounds[0]?.lanes[0]?.status!=='solved'}
 private startCooldowns(race:CubeRace):CubeStartCooldown[]{
  const now=Date.now();
  return race.entrants.flatMap(e=>{
   const cooldown=e.modelId?activeCubeCooldown(this.cooldowns,e.modelId,now):undefined;
   return cooldown?[{participantId:e.id,scope:cooldown.scope,until:cooldown.until}]:[];
  });
 }
 private view(race:CubeRace){
  const copy=structuredClone(race);if(active(copy)||copy.status==='draft')delete copy.seed;
  return {...copy,standings:cubeStandings(copy),...(copy.status==='draft'||this.resumable(copy)?{startCooldowns:this.startCooldowns(copy)}:{})};
 }
 list(){this.ensure();return this.store.all<{payload:string}>('SELECT payload FROM cube_races ORDER BY created_at DESC,id LIMIT 100').map(row=>{
  const r=JSON.parse(row.payload) as CubeRace;
  return {id:r.id,title:r.title,format:r.format,status:r.status,createdAt:r.createdAt,entrantCount:r.entrants.length,roundCount:r.rounds.length};
 })}
 get(id:string){return this.view(this.read(id))}
 create(raw:unknown){
  this.ensure();const cfg=cubeConfigSchema.parse(raw);
  const people=cfg.participantIds.map(id=>this.arena.participant(id));
  if(people.some(p=>!p.active||p.demo||p.participantType!=='fixed_model'||p.engineId||(!p.desktopModelId&&!apiProfile(p))))throw new ArenaError(422,'CUBE_MODELS','Выберите активные фиксированные модели с Arena Desktop или API.');
  if(new Set(people.map(modelIdentity)).size!==people.length)throw new ArenaError(422,'CUBE_DUPLICATE','Одна модель не может занимать два места.');
  const entrants=people.map(p=>({id:p.id,displayName:p.displayName,modelId:p.desktopModelId,profileId:apiProfile(p)?.id,color:p.color}));
  const seed=cfg.seed??randomUUID();
  const race:CubeRace={id:randomUUID(),title:cfg.title,format:cfg.format,limitSeconds:cfg.limitSeconds,seed,seedHash:createHash('sha256').update(seed).digest('hex'),status:'draft',createdAt:Date.now(),rulesVersion:cfg.settings?.mode==='solo'?cubeSoloRulesVersion:cfg.settings?cubeFastRulesVersion:cubeRulesVersion,entrants,rounds:[],...(cfg.settings?{settings:cfg.settings}:{})};
  this.save(race);return this.view(race);
 }
 start(id:string,consent=false){
  const race=this.read(id);
  const resume=this.resumable(race);
  if(this.job||race.status!=='draft'&&!resume)throw new ArenaError(409,'CUBE_STATE','Можно запустить новую гонку или продолжить остановленную одиночную сборку.');
  if(race.entrants.some(e=>e.modelId)&&!this.desktop)throw new ArenaError(503,'CUBE_DESKTOP','Подключите Arena Desktop.');
  for(const e of race.entrants){if(!e.modelId){const profile=apiFor(e);if(!profile)throw new ArenaError(422,'CUBE_PROFILE','Профиль API больше недоступен.');if(!consent)throw new ArenaError(422,'API_CONSENT','Подтвердите отдельный расход API.');this.apis.verify(profile)}}
  const cooldowns=this.startCooldowns(race);
  if(cooldowns.length===race.entrants.length){
   const until=Math.min(...cooldowns.map(c=>c.until));
   throw new ArenaError(409,'DESKTOP_COOLDOWN_ACTIVE','Все выбранные модели ограничены сохранённым лимитом Arena Desktop. Запросы не отправлены. Ближайшая разрешённая отправка не ранее '+new Date(until).toISOString()+'. Гонка остаётся черновиком.');
  }
  const release=this.reserve();
  const job:Job={race,controller:new AbortController(),promise:Promise.resolve(),release,stopRequested:false,resume};
  this.job=job;race.status='preparing';if(resume)delete race.errorCode;
  try{this.save(race)}catch(e){this.job=undefined;release();throw e}
  job.promise=this.run(job).catch(()=>{/* State persistence can fail only at the storage layer; release is unconditional. */});
  return this.view(race);
 }
 stop(id:string){
  const race=this.read(id);if(!active(race)||this.job?.race.id!==id)throw new ArenaError(409,'CUBE_STATE','Гонка не выполняется.');
  this.job.stopRequested=true;this.job.controller.abort();return this.get(id);
 }
 async close(){const job=this.job;if(job){job.stopRequested=true;job.controller.abort();await job.promise}}
 private async run(job:Job){
  const {race,controller}=job;
  let account:string|null|undefined,heartbeat:ReturnType<typeof setInterval>|undefined;
  try{
   if(race.entrants.some(e=>e.modelId)){
    const desktop=this.desktop!;account=(await desktop.checkSession(controller.signal,true)).current_account_id;
    const available=new Set((await desktop.catalogue(controller.signal)).map(m=>m.id));
    if(race.entrants.some(e=>e.modelId&&!available.has(e.modelId)))throw new ArenaError(422,'CUBE_MODEL_UNAVAILABLE','Выбранная модель недоступна в Arena Desktop.');
   }
   controller.signal.throwIfAborted();race.status='running';this.save(race);
   const pacing=new CubePacing(race.settings?.parallel??race.entrants.length,race.settings?.pacingMs??0,this.cooldowns);
   const unavailable=new Map<string,string>();
   const solo=race.settings?.mode==='solo';
   for(let index=1;index<=(race.format==='ao5'?5:1);index++){
    controller.signal.throwIfAborted();
    const cube=cubeFromMoves(cubeScramble(race.seed!,index,race.settings?.difficulty??7)),initial=structuredClone(cube.cubies);
    const existing=solo&&job.resume?race.rounds[0]:undefined;
    const round:CubeRound=existing??{index,initial,lanes:race.entrants.map(e=>({participantId:e.id,status:'solving',board:structuredClone(initial),progress:cube.progress(),moves:[],requests:0,invalidReplies:0,...(race.settings?{phase:'queued' as const,activeMs:0,timeouts:0,rateRetries:0}:{}),...(solo?{elapsedMs:0,timeline:[]}:{} )}))};
    if(!existing)race.rounds.push(round);
    round.startedAt??=Date.now();delete round.finishedAt;
    const start=performance.now(),limit=solo?Infinity:race.limitSeconds!*1000;
    if(solo){
     const lane=round.lanes[0];lane.status='solving';lane.phase='queued';delete lane.errorCode;delete lane.retryAt;
     job.clock={lane,base:lane.elapsedMs??0,start};
    }
    const wallLimit=race.settings?limit*race.entrants.length+180000:limit;
    const deadline=solo?new AbortController().signal:AbortSignal.timeout(wallLimit),signal=AbortSignal.any([controller.signal,deadline]);
    this.save(race);
    // Checkpoint the wall clock even during a long, silent response.
    if(solo){heartbeat=setInterval(()=>{try{this.save(race)}catch{race.errorCode='CUBE_STORAGE';controller.abort()}},5000);heartbeat.unref();}
    // Each lane is independent; v2 excludes local queue and cooldown from its active clock.
    const results=await Promise.allSettled(round.lanes.map((lane,i)=>{
     const entrant=race.entrants[i],blocked=unavailable.get(entrant.id);
     if(blocked){lane.status='error';lane.phase='done';lane.errorCode=blocked;return Promise.resolve();}
     return this.solve(job,round,lane,entrant,start,limit,deadline,signal,account,pacing);
    }));
    if(heartbeat){clearInterval(heartbeat);heartbeat=undefined;}
    this.freezeClock(job);round.finishedAt=Date.now();this.save(race);
    if(results.some(r=>r.status==='rejected')){race.errorCode??='CUBE_LANE_ERROR';controller.abort()}
    controller.signal.throwIfAborted();
    for(const lane of round.lanes)if(lane.status==='error'){unavailable.set(lane.participantId,lane.errorCode??'TRANSPORT_ERROR');race.errorCode??=lane.errorCode??'TRANSPORT_ERROR';}
    if(race.entrants.every(e=>unavailable.has(e.id)||pacing.blocked(e.modelId??e.id,!!e.modelId)))break;
   }
   race.status=race.errorCode?'interrupted':'completed';
  }catch(e){race.status=job.stopRequested?'cancelled':'interrupted';if(!job.stopRequested)race.errorCode??=code(e)}
  finally{
   if(heartbeat)clearInterval(heartbeat);
   this.freezeClock(job);
   for(const round of race.rounds){
    for(const lane of round.lanes)if(lane.status==='solving'||lane.status==='waiting')lane.status='cancelled';
    if(round.startedAt&&!round.finishedAt)round.finishedAt=Date.now();
   }
   try{this.save(race)}finally{this.job=undefined;job.release()}
  }
 }
 private freezeClock(job:Job){if(job.clock){const {lane,base,start}=job.clock;lane.elapsedMs=lane.status==='solved'&&lane.timeMs!==undefined?lane.timeMs:Math.max(lane.elapsedMs??0,Math.floor(base+performance.now()-start));delete lane.elapsedSince;delete job.clock;}}
 private async solve(job:Job,round:CubeRound,lane:CubeLane,entrant:CubeEntrant,start:number,limit:number,deadline:AbortSignal,signal:AbortSignal,account:string|null|undefined,pacing:CubePacing){
  const {race,controller}=job,cube=cubeFromBoard(lane.board),settings=race.settings;
  const solo=settings?.mode==='solo';
  const rateKey=entrant.modelId??entrant.id;
  const modern=!!settings,desktop=!!entrant.modelId;
  let chatId=randomUUID(),charged=lane.activeMs??0,invalid=false,consecutiveInvalid=0,consecutiveTimeouts=0,transportRetries=0,rateAttempts=0,feedback:string|undefined;
  const history:{prompt:string;answer:string}[]=[];
  const seen=new Set([JSON.stringify(cube.net())]);
  const remaining=()=>solo?Infinity:Math.max(0,limit-(modern?charged:performance.now()-start));
  const totalElapsed=()=>Math.max(0,Math.floor((job.clock?.base??0)+performance.now()-start));
  const hasBudget=()=>solo||lane.requests<cubeMaxRequests&&lane.moves.length<cubeMaxMoves;
  const phase=(value:CubeLanePhase,until?:number)=>{
   if(!modern)return;
   if(lane.phase===value&&lane.retryAt===until)return;
   lane.phase=value;lane.retryAt=until;this.save(race);
  };
  const fail=(errorCode:string)=>{lane.status='error';lane.errorCode=errorCode};
  const dnf=(errorCode:string)=>{lane.status='dnf';lane.errorCode=errorCode};
  try{
   while(hasBudget()){
    signal.throwIfAborted();if(remaining()<=0){dnf('TIME_LIMIT');return}
    phase('queued');
    const release=await pacing.acquire(rateKey,desktop,signal,until=>phase(until?'cooldown':'queued',until));
    const available=remaining();
    if(available<=0){release();dnf('TIME_LIMIT');return}
    const started=performance.now(),requestMs=solo?undefined:Math.max(1,Math.floor(Math.min(available,settings?settings.requestSeconds*1000:available)));
    const requestDeadline=requestMs===undefined?new AbortController().signal:AbortSignal.timeout(requestMs),turnSignal=AbortSignal.any([signal,requestDeadline]);
    let dispatched=false,httpStatus:number|undefined,terminal=false,providerWaiting=false,providerRateRetry=false,reply:string|undefined,error:unknown,elapsed=0;
    const id=randomUUID(),short=consecutiveTimeouts>0,maxMoves=solo?80:Math.min(cubeMaxMoves-lane.moves.length,settings?cubeBatchLimit(settings.mode):80,short&&modern?3:80);
    let prompt='';
    const buildPrompt=()=>{
     const spent=performance.now()-started;
     prompt=solo?cubeSoloPrompt(cube,id,totalElapsed(),lane.moves,feedback):settings?cubeFastPrompt(cube,id,available-spent,cubeMaxMoves-lane.moves.length,requestMs!-spent,settings.mode,lane.moves,feedback,short):cubePrompt(cube,id,remaining(),cubeMaxMoves-lane.moves.length,invalid);
     return prompt;
    };
    const trace=(event:TraceInput)=>{
     if(event.kind==='chat_dispatch'){dispatched=true;lane.requests++;phase('dispatching');this.save(race)}
     else if(event.kind==='http_headers'){httpStatus=event.status;phase('waiting')}
     else if(event.kind==='desktop_meta')phase('waiting');
     else if(event.kind==='pacing'||event.kind==='resume_wait'||event.kind==='desktop_retry'&&event.code==='rate_limit'){
      providerWaiting=true;providerRateRetry||=event.kind==='desktop_retry'&&event.code==='rate_limit';phase('provider_wait');
     }
     else if(event.kind==='desktop_retry'&&event.code==='account_switch'){race.errorCode='DESKTOP_ACCOUNT_CHANGED';controller.abort();}
     else if(event.kind==='first_reasoning'){providerWaiting=false;phase('reasoning');}
     else if(event.kind==='first_text'){providerWaiting=false;phase('answering');}
     else if(event.kind==='stream_done'){terminal=true;phase('checking')}
     else if(event.kind==='stream_error'&&event.code==='rate_limit')terminal=true;
    };
    if(modern)lane.activeSince=Date.now();
    phase('connecting');this.save(race);
    try{
     if(desktop){
      const status=await this.desktop!.checkSession(turnSignal);
      if(status.current_account_id!==account)throw new ArenaError(409,'DESKTOP_ACCOUNT_CHANGED','Аккаунт изменился во время гонки.');
      // Same isolated chat throughout the attempt. Every prompt still contains
      // the authoritative state in case the provider has renewed its context.
      if(!modern)chatId=randomUUID();
      reply=await this.desktop!.play({chatId,modelId:entrant.modelId!,prompt:buildPrompt(),preparePrompt:buildPrompt,signal:turnSignal,onTrace:trace,onChallenge:challenge=>{
       if(challenge){race.errorCode='DESKTOP_CHALLENGE';controller.abort()}
      }});
      terminal=true;
      const receivedAccount=await this.desktop!.checkSession(turnSignal);
      if(receivedAccount.current_account_id!==account)throw new ArenaError(409,'DESKTOP_ACCOUNT_CHANGED','Аккаунт изменился во время гонки.');
     }else reply=await this.apis.play(apiFor(entrant)!,buildPrompt(),modern?history.slice(-2):[],turnSignal,trace,requestMs===undefined?undefined:requestMs+1000);
     turnSignal.throwIfAborted();
    }catch(e){error=e}
    finally{
     elapsed=performance.now()-started;charged+=elapsed;
     if(modern){lane.activeMs=Math.floor(charged);delete lane.activeSince}
     // A rejected HTTP request or a terminal SSE rate error cannot still be
     // generating. Otherwise confirm stop before reusing/replacing a chat.
     if(error&&desktop&&dispatched&&!terminal&&(httpStatus===undefined||httpStatus===200)){
      phase('stopping');
      try{await this.desktop!.stop(chatId)}catch{fail('STOP_UNCONFIRMED');race.errorCode='STOP_UNCONFIRMED';controller.abort();}
     }
     release();this.save(race);
    }
    if(lane.status==='error')return;
    if(controller.signal.aborted){lane.status='cancelled';return}
    if(error){
     const rate=cubeRate(error),errorCode=code(error);
     if(rate){
      const retry=pacing.rate(rateKey,rate,(solo?rateAttempts++:lane.rateRetries??0)+(providerRateRetry?1:0),this.accountKey(account));
      lane.rateScope=rate.scope;lane.rateUntil=retry.until;lane.rateOrigin='provider';lane.rateObservedAt=retry.observedAt;lane.rateAccountKey=retry.accountKey;lane.lastIssue='DESKTOP_RATE_LIMIT';lane.rateRetries=(lane.rateRetries??0)+1;
      if(retry.retry&&!deadline.aborted&&remaining()>0&&hasBudget()){
       // The same account/model must wait. No rapid retry and no substitution.
       feedback='Previous request was rate-limited; use the current state and return a short batch.';
       phase('cooldown',retry.until);this.save(race);continue;
      }
      fail('DESKTOP_RATE_LIMIT');return;
     }
     if(modern&&requestDeadline.aborted&&desktop&&(providerWaiting||providerRateRetry)){
      // The client has its own pacer/auto-retries. A local timeout while it
      // is queued or retrying a 429 is not a failed chess-like decision.
      // Do not start another request for this lane on top of that retry.
      lane.lastIssue='DESKTOP_PACING_TIMEOUT';lane.rateUntil=pacing.defer(rateKey,'unknown',15000);
      fail('DESKTOP_PACING_TIMEOUT');return;
     }
     if(deadline.aborted||remaining()<=0){dnf('TIME_LIMIT');return}
     if(requestDeadline.aborted){
      if(!dispatched){fail('CUBE_CONNECT_TIMEOUT');return}
      lane.timeouts=(lane.timeouts??0)+1;lane.lastIssue='REQUEST_TIMEOUT';consecutiveTimeouts++;
      if(!modern||consecutiveTimeouts>=3){dnf('REQUEST_TIMEOUT_LIMIT');return}
      // Stop was confirmed above. Recover the same state, not a fallback move.
      chatId=randomUUID();history.length=0;feedback='Last request timed out. Return 1–3 moves immediately, not a full analysis.';this.save(race);continue;
     }
     if(modern&&desktop&&(errorCode==='DESKTOP_BUSY'||errorCode==='DESKTOP_CONTEXT')&&transportRetries<1&&hasBudget()){
      transportRetries++;lane.lastIssue=errorCode;
      if(errorCode==='DESKTOP_CONTEXT'){chatId=randomUUID();history.length=0;}
      feedback='Use only the current authoritative position. Return a short batch.';
      phase('cooldown',pacing.defer(rateKey,'model',2000));this.save(race);continue;
     }
     if(errorCode==='DESKTOP_ACCOUNT_CHANGED'||errorCode==='DESKTOP_AUTH'||errorCode==='DESKTOP_MEMORY'||errorCode==='DESKTOP_CHALLENGE'){
      fail(errorCode);race.errorCode=errorCode;controller.abort();return;
     }
     // API 429 lacks reliable retry scope; isolate the participant rather than
     // hammering the provider. All other transport failures are also isolated.
     fail(errorCode);return;
    }
    if(deadline.aborted||(modern?charged>=limit:performance.now()-start>=limit)){dnf('TIME_LIMIT');return}
    phase('checking');
    const moves=reply===undefined?null:modern?parseFastCubeReply(reply,id,maxMoves):parseCubeReply(reply,id);
    if(!moves||!solo&&moves.length>cubeMaxMoves-lane.moves.length){
     lane.invalidReplies++;lane.lastIssue='INVALID_REPLY';invalid=true;feedback='Invalid reply. Use the exact current decision ID and MOVES line; respect the batch limit.';this.save(race);
     if(solo?++consecutiveInvalid>=3:lane.invalidReplies>=2){if(solo)fail('INVALID_REPLY');else dnf('INVALID_REPLY');return}
     continue;
    }
    invalid=false;consecutiveInvalid=0;consecutiveTimeouts=0;feedback=undefined;
    const applied:string[]=[];
    for(const move of moves){cube.apply(move);applied.push(move);if(solo&&cube.solved())break;}
    lane.moves.push(...applied);lane.board=structuredClone(cube.cubies);lane.progress=cube.progress();
    if(solo)(lane.timeline??=[]).push({atMs:totalElapsed(),moveCount:lane.moves.length});
    if(modern){
     const key=JSON.stringify(cube.net());if(seen.has(key))feedback='You returned to an already visited position. Change strategy; do not repeat the same sequence.';
     seen.add(key);if(seen.size>4096)seen.delete(seen.values().next().value!);
     if(!desktop){history.push({prompt,answer:'DECISION_ID: '+id+'\nMOVES: '+applied.join(' ')});if(history.length>2)history.shift();}
    }
    if(cube.solved()){lane.status='solved';lane.timeMs=solo?totalElapsed():Math.floor((modern?charged:performance.now()-start)/10)*10;return}
    this.save(race);
   }
   dnf('MOVE_OR_REQUEST_LIMIT');
  }catch(e){
   if(controller.signal.aborted)lane.status='cancelled';
   else if(deadline.aborted||remaining()<=0)dnf('TIME_LIMIT');
   else {
    if(e instanceof CubeCooldownError){
     lane.rateScope=e.cooldown?.scope??'unknown';
     lane.rateUntil=e.cooldown?.until;
     lane.rateOrigin='cached';lane.rateObservedAt=e.cooldown?.observedAt;lane.rateAccountKey=e.cooldown?.accountKey;
    }
    fail(code(e));
   }
  }finally{
   if(solo)this.freezeClock(job);
   if(modern){lane.phase='done';delete lane.activeSince;delete lane.retryAt}
   this.save(race);
  }
 }
}
