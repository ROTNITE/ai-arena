import {createHash,randomUUID} from 'node:crypto';
import {ArenaError,type Arena} from './arena.js';
import type {Store} from '../db/store.js';
import type {ArenaDesktop} from '../transport/desktop.js';
import type {ChatApis} from '../transport/chat-api.js';
import {apiProfile} from '../../../../packages/shared/src/chat-profiles.js';
import {modelIdentity} from '../../../../packages/shared/src/model.js';
import {cubeConfigSchema,cubeRulesVersion,cubeScramble,cubeFromMoves,cubeFromBoard,cubePrompt,parseCubeReply,cubeMaxMoves,cubeMaxRequests,cubeStandings,type CubeRace,type CubeRound,type CubeLane,type CubeEntrant} from '../../../../packages/core/src/cube-race.js';

type Job={race:CubeRace;controller:AbortController;promise:Promise<void>;release:()=>void;stopRequested:boolean};
const active=(race:CubeRace)=>race.status==='running'||race.status==='preparing';
const code=(e:unknown)=>typeof e==='object'&&e!==null&&'code' in e&&typeof e.code==='string'?e.code:'TRANSPORT_ERROR';
const apiFor=(entrant:CubeEntrant)=>apiProfile({chatProfileId:entrant.profileId});
export class CubeRaces{
 private job?:Job;
 private readonly supported:boolean;
 constructor(private readonly store:Store,private readonly arena:Arena,private readonly desktop:ArenaDesktop|undefined,private readonly apis:ChatApis,private readonly reserve:()=>()=>void){
  this.supported=Number(store.db.prepare('PRAGMA user_version').get()?.user_version)>=7;
  if(this.supported)for(const row of store.all<{payload:string}>("SELECT payload FROM cube_races WHERE status IN ('running','preparing')")){
   const race=JSON.parse(row.payload) as CubeRace;race.status='interrupted';race.errorCode='SERVER_RESTART';
   for(const round of race.rounds){for(const lane of round.lanes)if(lane.status==='solving'||lane.status==='waiting')lane.status='cancelled';if(round.startedAt&&!round.finishedAt)round.finishedAt=Date.now();}
   this.save(race);
  }
 }
 private ensure(){if(!this.supported)throw new ArenaError(503,'CUBE_SCHEMA','Обновите базу данных для гонок кубиков.');}
 private read(id:string):CubeRace{
  this.ensure();const row=this.store.get<{payload:string}>('SELECT payload FROM cube_races WHERE id=?',id);
  if(!row)throw new ArenaError(404,'CUBE_NOT_FOUND','Гонка не найдена.');
  return JSON.parse(row.payload) as CubeRace;
 }
 private save(race:CubeRace){this.store.run('INSERT INTO cube_races(id,created_at,status,payload) VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE SET status=excluded.status,payload=excluded.payload',race.id,race.createdAt,race.status,JSON.stringify(race))}
 private view(race:CubeRace){const copy=structuredClone(race);if(active(copy)||copy.status==='draft')delete copy.seed;return {...copy,standings:cubeStandings(copy)}}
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
  const race:CubeRace={id:randomUUID(),title:cfg.title,format:cfg.format,limitSeconds:cfg.limitSeconds,seed,seedHash:createHash('sha256').update(seed).digest('hex'),status:'draft',createdAt:Date.now(),rulesVersion:cubeRulesVersion,entrants,rounds:[]};
  this.save(race);return this.view(race);
 }
 start(id:string,consent=false){
  const race=this.read(id);
  if(this.job||race.status!=='draft')throw new ArenaError(409,'CUBE_STATE','Можно запустить только одну новую гонку. Повторите эксперимент в новой гонке.');
  if(race.entrants.some(e=>e.modelId)&&!this.desktop)throw new ArenaError(503,'CUBE_DESKTOP','Подключите Arena Desktop.');
  for(const e of race.entrants){if(!e.modelId){const profile=apiFor(e);if(!profile)throw new ArenaError(422,'CUBE_PROFILE','Профиль API больше недоступен.');if(!consent)throw new ArenaError(422,'API_CONSENT','Подтвердите отдельный расход API.');this.apis.verify(profile)}}
  const release=this.reserve();
  const job:Job={race,controller:new AbortController(),promise:Promise.resolve(),release,stopRequested:false};
  this.job=job;race.status='preparing';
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
  let account:string|null|undefined;
  try{
   if(race.entrants.some(e=>e.modelId)){
    const desktop=this.desktop!;account=(await desktop.checkSession(controller.signal,true)).current_account_id;
    const available=new Set((await desktop.catalogue(controller.signal)).map(m=>m.id));
    if(race.entrants.some(e=>e.modelId&&!available.has(e.modelId)))throw new ArenaError(422,'CUBE_MODEL_UNAVAILABLE','Выбранная модель недоступна в Arena Desktop.');
   }
   controller.signal.throwIfAborted();race.status='running';this.save(race);
   for(let index=1;index<=(race.format==='ao5'?5:1);index++){
    controller.signal.throwIfAborted();
    const cube=cubeFromMoves(cubeScramble(race.seed!,index)),initial=structuredClone(cube.cubies);
    const round:CubeRound={index,initial,lanes:race.entrants.map(e=>({participantId:e.id,status:'solving',board:structuredClone(initial),progress:cube.progress(),moves:[],requests:0,invalidReplies:0}))};
    race.rounds.push(round);
    round.startedAt=Date.now();const start=performance.now(),limit=race.limitSeconds*1000;
    const deadline=AbortSignal.timeout(limit),signal=AbortSignal.any([controller.signal,deadline]);
    this.save(race);
    // No sequential dispatch or reuse of chats. All lanes share the same clock origin.
    const results=await Promise.allSettled(round.lanes.map((lane,i)=>this.solve(job,round,lane,race.entrants[i],start,limit,deadline,signal,account)));
    round.finishedAt=Date.now();this.save(race);
    if(results.some(r=>r.status==='rejected')){race.errorCode??='CUBE_LANE_ERROR';controller.abort()}
    controller.signal.throwIfAborted();
   }
   race.status='completed';
  }catch(e){race.status=job.stopRequested?'cancelled':'interrupted';if(!job.stopRequested)race.errorCode??=code(e)}
  finally{
   for(const round of race.rounds){
    for(const lane of round.lanes)if(lane.status==='solving'||lane.status==='waiting')lane.status='cancelled';
    if(round.startedAt&&!round.finishedAt)round.finishedAt=Date.now();
   }
   try{this.save(race)}finally{this.job=undefined;job.release()}
  }
 }
 private async solve(job:Job,round:CubeRound,lane:CubeLane,entrant:CubeEntrant,start:number,limit:number,deadline:AbortSignal,signal:AbortSignal,account:string|null|undefined){
  const {race,controller}=job;const cube=cubeFromBoard(round.initial);
  let chatId:string|undefined;
  const time=()=>Math.max(0,performance.now()-start);
  try{
   let invalid=false;
   while(lane.requests<cubeMaxRequests&&lane.moves.length<cubeMaxMoves){
    signal.throwIfAborted();if(time()>=limit){lane.status='dnf';lane.errorCode='TIME_LIMIT';return}
    const id=randomUUID(),prompt=cubePrompt(cube,id,limit-time(),cubeMaxMoves-lane.moves.length,invalid);
    lane.requests++;
    let reply:string;
    if(entrant.modelId){
     const status=await this.desktop!.checkSession(signal);
     if(status.current_account_id!==account)throw new ArenaError(409,'DESKTOP_ACCOUNT_CHANGED','Аккаунт изменился во время гонки.');
     chatId=randomUUID();
     reply=await this.desktop!.play({chatId,modelId:entrant.modelId,prompt,signal,onChallenge:challenge=>{
      if(challenge){race.errorCode='DESKTOP_CHALLENGE';controller.abort()}
     }});
     const receivedAccount=await this.desktop!.checkSession(signal);
     if(receivedAccount.current_account_id!==account)throw new ArenaError(409,'DESKTOP_ACCOUNT_CHANGED','Аккаунт изменился во время гонки.');
     chatId=undefined;
    }else{
     reply=await this.apis.play(apiFor(entrant)!,prompt,[],signal,()=>{},limit+1000);
    }
    const received=time();signal.throwIfAborted();
    if(received>=limit){lane.status='dnf';lane.errorCode='TIME_LIMIT';return}
    const moves=parseCubeReply(reply,id);
    if(!moves||moves.length>cubeMaxMoves-lane.moves.length){
     lane.invalidReplies++;invalid=true;this.save(race);
     if(lane.invalidReplies>=2){lane.status='dnf';lane.errorCode='INVALID_REPLY';return}
     continue;
    }
    invalid=false;
    for(const move of moves)cube.apply(move);
    lane.moves.push(...moves);lane.board=structuredClone(cube.cubies);lane.progress=cube.progress();
    if(cube.solved()){
     lane.status='solved';lane.timeMs=Math.floor(received/10)*10;return;
    }
    this.save(race);
   }
   lane.status='dnf';lane.errorCode='MOVE_OR_REQUEST_LIMIT';
  }catch(e){
   if(chatId){
    try{await this.desktop!.stop(chatId)}catch{lane.status='error';lane.errorCode='STOP_UNCONFIRMED';race.errorCode=lane.errorCode;controller.abort();return}
   }
   if(controller.signal.aborted){lane.status='cancelled';return}
   if(deadline.aborted||time()>=limit){lane.status='dnf';lane.errorCode='TIME_LIMIT';return}
   lane.status='error';lane.errorCode=code(e);race.errorCode=lane.errorCode;controller.abort();
  }finally{this.save(race)}
 }
}
