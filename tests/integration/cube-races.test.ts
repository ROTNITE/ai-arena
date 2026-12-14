import {expect,test,vi} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createServer} from '../../apps/server/src/api.js';
import {openStore} from '../../apps/server/src/db/store.js';
import {ArenaDesktop} from '../../apps/server/src/transport/desktop.js';
import {ChatApis} from '../../apps/server/src/transport/chat-api.js';
import {chatProfiles} from '../../packages/shared/src/chat-profiles.js';
import {cubeScramble,cubeFromMoves,cubeFromBoard,cubeFacelets,cubeElapsedMs,cubeReplayMoveCount,type CubeRace,type CubeStanding} from '../../packages/core/src/cube-race.js';
import {inverse} from '../../packages/core/src/cubic-engine.js';
import {fakeDesktop,done,event,decisionId,type Send} from '../fixtures/arena-desktop-mock.js';
import type {ServerResponse} from 'node:http';
type View=CubeRace&{standings:CubeStanding[]};
const solution=(seed:string,round:number)=>cubeScramble(seed,round).toReversed().map(inverse);
const reply=(send:Send,moves:string[])=>'DECISION_ID: '+decisionId(send)+'\nACTION: '+JSON.stringify({moves});
test('four simultaneous lanes × five rounds, same state, distinct chats, exact solved positions, persistent history and ranks',async()=>{
 const seed='four-lane-private-test-seed';let round=1;
 const pending:{res:ServerResponse;send:Send}[]=[];
 const mock=await fakeDesktop((res,send)=>{
  pending.push({res,send});
  // If implementation is sequential, nobody receives a reply and this test fails.
  if(pending.length===4){
   const moves=solution(seed,round++);
   pending.splice(0).forEach((p,i)=>setTimeout(()=>done(p.res,p.send,reply(p.send,moves)),i*35));
  }
 });
 const dir=mkdtempSync(join(tmpdir(),'cube-race-')),dbPath=join(dir,'arena.sqlite');
 const ctx=createServer({store:openStore(dbPath),desktop:new ArenaDesktop(mock.port)});
 let id:string|undefined;
 try{
  const imported=await ctx.autoplay.sync();
  const created=await ctx.app.inject({method:'POST',url:'/api/v1/cube-races',payload:{title:'Four lane Ao5',participantIds:imported.ids.slice(0,4),seed,format:'ao5',limitSeconds:15}});
  expect(created.statusCode,created.body).toBe(201);const draft=created.json<View>();id=draft.id;expect(draft.seed).toBeUndefined();
  const path='/api/v1/cube-races/'+id;
  expect((await ctx.app.inject({method:'POST',url:path+'/start',payload:{}})).statusCode).toBe(202);
  expect((await ctx.app.inject({method:'POST',url:path+'/start',payload:{}})).statusCode).toBe(409);
  await expect.poll(()=>ctx.cubeRaces.get(id!).status,{timeout:12000}).toBe('completed');
  const race=ctx.cubeRaces.get(id);
  expect(race.seed).toBe(seed);expect(race.rounds).toHaveLength(5);expect(mock.turns).toHaveLength(20);
  expect(new Set(mock.turns.map(t=>t.chat_id)).size).toBe(20);expect(new Set(mock.turns.map(decisionId)).size).toBe(20);
  for(const [i,r] of race.rounds.entries()){
   expect(r.lanes).toHaveLength(4);
   const turns=mock.turns.slice(i*4,i*4+4),facelets=JSON.stringify(cubeFacelets(cubeFromMoves(cubeScramble(seed,i+1))));
   expect(new Set(turns.map(t=>t.model_id)).size).toBe(4);
   for(const t of turns){expect(t.message).toContain('FACELETS: '+facelets);expect(t.message).not.toContain(seed);expect(t.tools).toBe(false)}
   expect(r.lanes.every(l=>l.status==='solved'&&l.progress===54&&l.requests===1&&l.moves.length===22&&cubeFromBoard(l.board).solved())).toBe(true);
   expect(r.lanes.every(l=>l.timeMs!==undefined&&l.timeMs>=0&&l.timeMs<15000)).toBe(true);
  }
  expect(race.standings.every(s=>s.rank!==null&&s.averageMs!==null&&s.solved===5)).toBe(true);
  expect((await ctx.app.inject('/api/v1/cube-races')).json()[0]).toMatchObject({id,status:'completed',entrantCount:4,roundCount:5});
  await ctx.app.close();
  const reopened=createServer({store:openStore(dbPath)});
  try{expect(reopened.cubeRaces.get(id)).toEqual(race)}finally{await reopened.app.close()}
 }finally{await ctx.app.close().catch(()=>{});await mock.close();rmSync(dir,{recursive:true,force:true})}
},25000);
test('invalid batches are atomic; two invalid replies give DNF; a partial solution receives the new facelets',async()=>{
 const seed='partial-solve';const counts=new Map<string,number>();let badId:string|undefined;
 const moves=solution(seed,1);
 const mock=await fakeDesktop((res,send)=>{
  const n=(counts.get(send.model_id)??0)+1;counts.set(send.model_id,n);badId??=send.model_id;
  if(send.model_id===badId){done(res,send,reply(send,['R','X']));return}
  done(res,send,reply(send,n===1?moves.slice(0,8):moves.slice(8)));
 });
 const ctx=createServer({store:openStore(':memory:'),desktop:new ArenaDesktop(mock.port)});
 try{
  const p=await ctx.autoplay.sync(),race=ctx.cubeRaces.create({title:'Single',participantIds:p.ids.slice(0,2),format:'single',seed});
  ctx.cubeRaces.start(race.id);
  await expect.poll(()=>ctx.cubeRaces.get(race.id).status,{timeout:8000}).toBe('completed');
  const result=ctx.cubeRaces.get(race.id),lanes=result.rounds[0].lanes;
  const failed=lanes.find(l=>l.status==='dnf')!,success=lanes.find(l=>l.status==='solved')!;
  expect(failed).toMatchObject({moves:[],requests:2,invalidReplies:2,errorCode:'INVALID_REPLY'});
  expect(failed.board).toEqual(result.rounds[0].initial);expect(success.moves).toEqual(moves);expect(success.requests).toBe(2);
  const good=mock.turns.filter(t=>t.model_id!==badId);
  expect(good[1].message).toContain('FACELETS: '+JSON.stringify(cubeFacelets(cubeFromMoves([...cubeScramble(seed,1),...moves.slice(0,8)]))));
  expect(good[1].message).not.toContain(seed);expect(result.standings[0]).toMatchObject({rank:1,solved:1});
 }finally{await ctx.app.close();await mock.close()}
});
test('race cancellation aborts all concurrent chats, prevents other auto matches, and never awards ranks',async()=>{
 const mock=await fakeDesktop(()=>{/* intentionally leave SSE open until aborted */});
 const ctx=createServer({store:openStore(':memory:'),desktop:new ArenaDesktop(mock.port)});
 try{
  const p=await ctx.autoplay.sync(),race=ctx.cubeRaces.create({title:'Stop test',participantIds:p.ids.slice(0,3),format:'single',limitSeconds:60});
  const other=ctx.arena.createCustomMatch({title:'Other',game:'chess',entrants:p.ids.slice(0,2)});
  ctx.cubeRaces.start(race.id);
  await expect.poll(()=>mock.turns.length,{timeout:6000}).toBe(3);
  expect(()=>ctx.autoplay.start(other.id)).toThrow('Сначала завершите гонку кубиков');
  expect(()=>ctx.cubeRaces.start(race.id)).toThrow();
  ctx.cubeRaces.stop(race.id);
  await expect.poll(()=>ctx.cubeRaces.get(race.id).status,{timeout:8000}).toBe('cancelled');
  const result=ctx.cubeRaces.get(race.id);expect(result.standings.every(s=>s.rank===null)).toBe(true);expect(result.rounds[0].lanes.every(l=>l.status==='cancelled')).toBe(true);
  expect(mock.stops).toHaveLength(3);const release=ctx.autoplay.reserveExternal();release();
 }finally{await ctx.app.close();await mock.close()}
});
test('transport errors and restart interrupt a race instead of silently ranking it; API requires consent',async()=>{
 const mock=await fakeDesktop((res,send)=>{res.end();void send});
 const store=openStore(':memory:'),ctx=createServer({store,desktop:new ArenaDesktop(mock.port),chatApis:new ChatApis(()=> 'test-key')});
 try{
  const p=await ctx.autoplay.sync(),race=ctx.cubeRaces.create({title:'Transport',participantIds:p.ids.slice(0,2),format:'single'});
  ctx.cubeRaces.start(race.id);
  await expect.poll(()=>ctx.cubeRaces.get(race.id).status,{timeout:8000}).toBe('interrupted');
  expect(ctx.cubeRaces.get(race.id).standings.every(s=>s.rank===null)).toBe(true);
  const apiIds=ctx.arena.importChatProfiles(chatProfiles.filter(p=>p.channel==='api').slice(0,2).map(p=>p.id)).ids;
  const apiRace=ctx.cubeRaces.create({title:'API',participantIds:apiIds});
  expect(()=>ctx.cubeRaces.start(apiRace.id)).toThrow('Подтвердите отдельный расход API');
  const snapshot={...ctx.cubeRaces.get(race.id),status:'running'};
  store.run("UPDATE cube_races SET status='running',payload=? WHERE id=?",JSON.stringify(snapshot),race.id);
  const {CubeRaces}=await import('../../apps/server/src/services/cube-races.js');
  const recovered=new CubeRaces(store,ctx.arena,undefined,new ChatApis(),()=>()=>{});
  expect(recovered.get(race.id)).toMatchObject({status:'interrupted',errorCode:'SERVER_RESTART'});
 }finally{await ctx.app.close();await mock.close()}
});

test('shared hard deadline stops unanswered lanes, records DNF and awards no false win',async()=>{
 const mock=await fakeDesktop(()=>{/* no response before the cutoff */});
 const ctx=createServer({store:openStore(':memory:'),desktop:new ArenaDesktop(mock.port)});
 try{
  const p=await ctx.autoplay.sync(),race=ctx.cubeRaces.create({title:'Deadline',participantIds:p.ids.slice(0,2),format:'single',limitSeconds:15});
  ctx.cubeRaces.start(race.id);
  await expect.poll(()=>ctx.cubeRaces.get(race.id).status,{timeout:24000,interval:150}).toBe('completed');
  const result=ctx.cubeRaces.get(race.id),round=result.rounds[0];
  expect(round.lanes.every(l=>l.status==='dnf'&&l.errorCode==='TIME_LIMIT'&&l.moves.length===0)).toBe(true);
  expect(round.finishedAt!-round.startedAt!).toBeGreaterThanOrEqual(14950);expect(mock.stops).toHaveLength(2);
  expect(result.standings.every(s=>s.rank===null&&s.bestMs===null)).toBe(true);
 }finally{await ctx.app.close();await mock.close()}
},30000);

const fastSettings={difficulty:2,mode:'step',requestSeconds:10,parallel:4,pacingMs:500};
const fastSolution=(seed:string,round=1)=>cubeScramble(seed,round,2).toReversed().map(inverse);
const fastReply=(send:Send,moves:string[])=>'DECISION_ID: '+decisionId(send)+'\nMOVES: '+moves.join(' ');
test('v2: recover model-scoped rate limit while others finish; same attempt chat and no penalty for cooldown',async()=>{
 const seed='rate-recovery',moves=fastSolution(seed),counts=new Map<string,number>();let rateModel:string|undefined,limitedAt=0,retriedAt=0;
 const mock=await fakeDesktop((res,send)=>{
  const n=(counts.get(send.model_id)??0)+1;counts.set(send.model_id,n);rateModel??=send.model_id;
  if(send.model_id===rateModel&&n===1){limitedAt=Date.now();event(res,{type:'error',code:'rate_limit',message:'That model is rate-limited',wait:1});res.end();return}
  if(send.model_id===rateModel){retriedAt=Date.now();done(res,send,fastReply(send,moves));return}
  if(n===1){event(res,{type:'reasoning',text:'fixture analysis'});setTimeout(()=>done(res,send,fastReply(send,moves.slice(0,2))),100);return}
  done(res,send,fastReply(send,moves.slice(2)));
 });
 const ctx=createServer({store:openStore(':memory:'),desktop:new ArenaDesktop(mock.port)});
 try{
  const p=await ctx.autoplay.sync(),race=ctx.cubeRaces.create({title:'Rate recovery',participantIds:p.ids.slice(0,3),format:'single',limitSeconds:15,seed,settings:fastSettings});
  expect(race.rulesVersion).toBe('cubic-race-v2');ctx.cubeRaces.start(race.id);
  await expect.poll(()=>ctx.cubeRaces.get(race.id).rounds[0]?.lanes.filter(l=>l.status==='solved').length,{timeout:4000}).toBe(2);
  const waiting=ctx.cubeRaces.get(race.id).rounds[0].lanes.find(l=>l.rateRetries===1)!;
  expect(waiting).toMatchObject({status:'solving',phase:'cooldown',rateScope:'model'});
  await expect.poll(()=>ctx.cubeRaces.get(race.id).status,{timeout:10000}).toBe('completed');
  const result=ctx.cubeRaces.get(race.id);expect(result.rounds[0].lanes.every(l=>l.status==='solved'&&l.moves.length===4&&l.progress===54)).toBe(true);
  expect(retriedAt-limitedAt).toBeGreaterThanOrEqual(4900);
  const recovered=result.rounds[0].lanes.find(l=>l.rateRetries===1)!;expect(recovered.activeMs).toBeLessThan(3000);
  expect(result.standings.every(s=>s.rank!==null)).toBe(true);
  for(const [id] of counts){const turns=mock.turns.filter(t=>t.model_id===id);expect(turns).toHaveLength(2);expect(turns[0].chat_id).toBe(turns[1].chat_id);expect(turns[0].message).not.toContain(seed);expect(turns[1].message).toContain('LAST_ACCEPTED_MOVES: '+(id===rateModel?'none':moves.slice(0,2).join(' ')))}
  expect(mock.stops).toHaveLength(0);
 }finally{await ctx.app.close();await mock.close()}
},18000);
test('persistent model rate limit preserves other lanes and respects cooldown across races and server restart',async()=>{
 const seed='permanent-limit',moves=fastSolution(seed);let blocked:string|undefined;
 const mock=await fakeDesktop((res,send)=>{
  blocked??=send.model_id;
  if(send.model_id===blocked){event(res,{type:'error',code:'rate_limit',message:'That model is rate-limited',wait:120});res.end();return}
  done(res,send,fastReply(send,moves));
 });
 const directory=mkdtempSync(join(tmpdir(),'cube-rate-restart-')),dbPath=join(directory,'arena.sqlite');
 const ctx=createServer({store:openStore(dbPath),desktop:new ArenaDesktop(mock.port)});
 try{
  const p=await ctx.autoplay.sync(),cfg={title:'Permanent',participantIds:p.ids.slice(0,3),format:'single',seed,settings:fastSettings};
  const race=ctx.cubeRaces.create(cfg);ctx.cubeRaces.start(race.id);
  await expect.poll(()=>ctx.cubeRaces.get(race.id).status,{timeout:8000}).toBe('interrupted');
  const result=ctx.cubeRaces.get(race.id);expect(result.errorCode).toBe('DESKTOP_RATE_LIMIT');
  expect(result.rounds[0].lanes.filter(l=>l.status==='solved')).toHaveLength(2);
  const original=result.rounds[0].lanes.find(l=>l.status==='error')!;
  expect(original).toMatchObject({errorCode:'DESKTOP_RATE_LIMIT',rateScope:'model',rateOrigin:'provider',requests:1});
  expect(result.standings.every(s=>s.rank===null)).toBe(true);
  const again=ctx.cubeRaces.create(cfg);ctx.cubeRaces.start(again.id);
  await expect.poll(()=>ctx.cubeRaces.get(again.id).status,{timeout:8000}).toBe('interrupted');
  expect(mock.turns.filter(t=>t.model_id===blocked)).toHaveLength(1);
  expect(ctx.cubeRaces.get(again.id).rounds[0].lanes.filter(l=>l.status==='solved')).toHaveLength(2);
  expect(ctx.cubeRaces.get(again.id).rounds[0].lanes.find(l=>l.status==='error')).toMatchObject({rateOrigin:'cached',rateUntil:original.rateUntil,requests:0});
  await ctx.app.close();
  const reopened=createServer({store:openStore(dbPath),desktop:new ArenaDesktop(mock.port)});
  try{
   const third=reopened.cubeRaces.create(cfg);reopened.cubeRaces.start(third.id);
   await expect.poll(()=>reopened.cubeRaces.get(third.id).status,{timeout:8000}).toBe('interrupted');
   expect(mock.turns.filter(t=>t.model_id===blocked)).toHaveLength(1);
   expect(reopened.cubeRaces.get(third.id).rounds[0].lanes.filter(l=>l.status==='solved')).toHaveLength(2);
   expect(reopened.cubeRaces.get(third.id).rounds[0].lanes.find(l=>l.status==='error')).toMatchObject({rateOrigin:'cached',rateUntil:original.rateUntil,requests:0});
  }finally{await reopened.app.close()}
 }finally{await ctx.app.close().catch(()=>{});await mock.close();rmSync(directory,{recursive:true,force:true})}
},24000);
test('daily account limit blocks queued Desktop requests without probing other models or fake ranks',async()=>{
 const mock=await fakeDesktop(res=>{event(res,{type:'error',code:'rate_limit',message:'Daily usage limit reached',wait:3600});res.end()});
 const ctx=createServer({store:openStore(':memory:'),desktop:new ArenaDesktop(mock.port)});
 try{
  const p=await ctx.autoplay.sync(),race=ctx.cubeRaces.create({title:'Daily',participantIds:p.ids.slice(0,4),format:'ao5',settings:{...fastSettings,parallel:1}});
  ctx.cubeRaces.start(race.id);await expect.poll(()=>ctx.cubeRaces.get(race.id).status,{timeout:8000}).toBe('interrupted');
  const result=ctx.cubeRaces.get(race.id);expect(mock.turns).toHaveLength(1);expect(result.rounds).toHaveLength(1);
  expect(result.rounds[0].lanes.every(l=>l.status==='error'&&l.errorCode==='DESKTOP_RATE_LIMIT')).toBe(true);
  expect(result.standings.every(s=>s.rank===null)).toBe(true);
 }finally{await ctx.app.close();await mock.close()}
});
test('per-request timeout stops the old chat, preserves state, then accepts a fast recovery batch',async()=>{
 const seed='short-deadline',moves=fastSolution(seed);let slow:string|undefined;
 const counts=new Map<string,number>();
 const mock=await fakeDesktop((res,send)=>{
  const n=(counts.get(send.model_id)??0)+1;counts.set(send.model_id,n);slow??=send.model_id;
  if(send.model_id===slow&&n===1){event(res,{type:'reasoning',text:'fixture slow reasoning'});return}
  if(send.model_id===slow&&n===2){done(res,send,fastReply(send,moves.slice(0,3)));return}
  done(res,send,fastReply(send,send.model_id===slow?moves.slice(3):moves));
 });
 const ctx=createServer({store:openStore(':memory:'),desktop:new ArenaDesktop(mock.port)});
 try{
  const p=await ctx.autoplay.sync(),race=ctx.cubeRaces.create({title:'Timeout recovery',participantIds:p.ids.slice(0,2),format:'single',limitSeconds:15,seed,settings:{...fastSettings,requestSeconds:5}});
  ctx.cubeRaces.start(race.id);
  await expect.poll(()=>ctx.cubeRaces.get(race.id).status,{timeout:13000}).toBe('completed');
  const result=ctx.cubeRaces.get(race.id),lane=result.rounds[0].lanes.find(l=>l.timeouts===1)!;
  expect(lane).toMatchObject({status:'solved',moves,requests:3,invalidReplies:0});
  const turns=mock.turns.filter(t=>t.model_id===slow);expect(turns).toHaveLength(3);
  expect(turns[1].chat_id).not.toBe(turns[0].chat_id);expect(turns[1].chat_id).toBe(turns[2].chat_id);
  expect(turns[1].message).toContain('Return 1–3 sequential moves now');expect(turns[1].message).toContain('LAST_ACCEPTED_MOVES: none');expect(mock.stops).toHaveLength(1);
 }finally{await ctx.app.close();await mock.close()}
},20000);
test('parallel cap preserves concurrent progress but does not charge the local queue',async()=>{
 const seed='parallel-cap',moves=fastSolution(seed);let inFlight=0,maximum=0;
 const mock=await fakeDesktop((res,send)=>{
  inFlight++;maximum=Math.max(inFlight,maximum);
  setTimeout(()=>{inFlight--;done(res,send,fastReply(send,moves))},1200);
 });
 const ctx=createServer({store:openStore(':memory:'),desktop:new ArenaDesktop(mock.port)});
 try{
  const p=await ctx.autoplay.sync(),race=ctx.cubeRaces.create({title:'Parallel',participantIds:p.ids.slice(0,4),format:'single',seed,settings:{...fastSettings,parallel:2}});
  ctx.cubeRaces.start(race.id);await expect.poll(()=>ctx.cubeRaces.get(race.id).status,{timeout:10000}).toBe('completed');
  const result=ctx.cubeRaces.get(race.id),round=result.rounds[0];
  expect(maximum).toBe(2);expect(round.lanes.every(l=>l.status==='solved'&&(l.timeMs??Infinity)<2500)).toBe(true);
  expect(round.finishedAt!-round.startedAt!).toBeGreaterThan(2400);
 }finally{await ctx.app.close();await mock.close()}
},15000);

test('Desktop internal pacing timeout is not treated as model DNF and never stacks a fresh request',async()=>{
 const seed='desktop-pacing',moves=fastSolution(seed);let slow:string|undefined;
 const mock=await fakeDesktop((res,send)=>{
  slow??=send.model_id;
  if(send.model_id===slow){
   event(res,{type:'notice',text:"Pacing requests to stay under Arena's rate limits — sending in a few seconds."});
   event(res,{type:'auto_retry',attempt:1,max:2,code:'rate_limit'});return;
  }
  done(res,send,fastReply(send,moves));
 });
 const ctx=createServer({store:openStore(':memory:'),desktop:new ArenaDesktop(mock.port)});
 try{
  const p=await ctx.autoplay.sync(),race=ctx.cubeRaces.create({title:'Pacing',participantIds:p.ids.slice(0,2),format:'single',limitSeconds:15,seed,settings:{...fastSettings,requestSeconds:5}});
  ctx.cubeRaces.start(race.id);
  await expect.poll(()=>ctx.cubeRaces.get(race.id).rounds[0]?.lanes.some(l=>l.phase==='provider_wait'),{timeout:3500}).toBe(true);
  await expect.poll(()=>ctx.cubeRaces.get(race.id).status,{timeout:12000}).toBe('interrupted');
  const result=ctx.cubeRaces.get(race.id);
  expect(result.rounds[0].lanes.find(l=>l.status==='error')).toMatchObject({errorCode:'DESKTOP_PACING_TIMEOUT',requests:1,invalidReplies:0});
  expect(result.rounds[0].lanes.filter(l=>l.status==='solved')).toHaveLength(1);
  expect(mock.turns.filter(t=>t.model_id===slow)).toHaveLength(1);expect(mock.stops).toHaveLength(1);
  expect(result.standings.every(s=>s.rank===null)).toBe(true);
 }finally{await ctx.app.close();await mock.close()}
},16000);
test('HTTP 429 Retry-After is preserved even if the body has a shorter wait',async()=>{
 const mock=await fakeDesktop();
 const request:typeof fetch=async(input,init)=>{
  if(typeof input==='string'&&input.endsWith('/api/chat')){
   return new Response(JSON.stringify({code:'rate_limit',message:'That model is rate-limited',wait:1}),{status:429,headers:{'content-type':'application/json','retry-after':'120'}});
  }
  return fetch(input,init);
 };
 try{
  const desktop=new ArenaDesktop(mock.port,request);
  await expect(desktop.play({chatId:'http-rate-test',modelId:'fixture',prompt:'test',signal:new AbortController().signal,onChallenge:()=>{}})).rejects.toMatchObject({code:'DESKTOP_RATE_LIMIT',rate:{rateScope:'model',retryAfterSeconds:120}});
 }finally{await mock.close()}
});

test('account cooldown blocks new all-Desktop race before start, retains exact reset across restart, and permits a fresh send after expiry',async()=>{
 const seed='account-preflight',moves=fastSolution(seed);
 let limited=true;
 const mock=await fakeDesktop((res,send)=>{
  if(limited){event(res,{type:'error',code:'rate_limit',message:'We are rate-limiting this account',wait:1980});res.end();return}
  done(res,send,fastReply(send,moves));
 });
 const directory=mkdtempSync(join(tmpdir(),'cube-account-preflight-')),dbPath=join(directory,'arena.sqlite');
 const ctx=createServer({store:openStore(dbPath),desktop:new ArenaDesktop(mock.port)});
 const realNow=Date.now.bind(Date);
 try{
  const p=await ctx.autoplay.sync(),cfg={title:'Account limit',participantIds:p.ids.slice(0,4),format:'single',seed,settings:{...fastSettings,parallel:1}};
  const first=ctx.cubeRaces.create(cfg);ctx.cubeRaces.start(first.id);
  await expect.poll(()=>ctx.cubeRaces.get(first.id).status,{timeout:8000}).toBe('interrupted');
  const lanes=ctx.cubeRaces.get(first.id).rounds[0].lanes;
  const until=lanes.find(l=>l.requests===1)!.rateUntil!;
  expect(lanes.every(l=>l.rateUntil===until&&l.rateScope==='account')).toBe(true);
  expect(mock.turns).toHaveLength(1);
  const draft=ctx.cubeRaces.create(cfg);
  expect(draft.startCooldowns).toHaveLength(4);
  const path='/api/v1/cube-races/'+draft.id+'/start';
  const denied=await ctx.app.inject({method:'POST',url:path,payload:{}});
  expect(denied.statusCode).toBe(409);expect(denied.json().code).toBe('DESKTOP_COOLDOWN_ACTIVE');
  expect(ctx.cubeRaces.get(draft.id)).toMatchObject({status:'draft',rounds:[]});
  expect(mock.turns).toHaveLength(1);
  await ctx.app.close();
  const reopened=createServer({store:openStore(dbPath),desktop:new ArenaDesktop(mock.port)});
  try{
   expect(reopened.cubeRaces.get(draft.id).startCooldowns?.every(c=>c.until===until)).toBe(true);
   expect(()=>reopened.cubeRaces.start(draft.id)).toThrow('Гонка остаётся черновиком');
   expect(mock.turns).toHaveLength(1);
   limited=false;
   const offset=until-realNow()+1000;vi.spyOn(Date,'now').mockImplementation(()=>realNow()+offset);
   expect(reopened.cubeRaces.get(draft.id).startCooldowns).toEqual([]);
   reopened.cubeRaces.start(draft.id);
   await expect.poll(()=>reopened.cubeRaces.get(draft.id).status,{timeout:8000}).toBe('completed');
   expect(mock.turns).toHaveLength(5);
   expect(reopened.cubeRaces.get(draft.id).rounds[0].lanes.every(l=>l.status==='solved')).toBe(true);
  }finally{vi.restoreAllMocks();await reopened.app.close()}
 }finally{vi.restoreAllMocks();await ctx.app.close().catch(()=>{});await mock.close();rmSync(directory,{recursive:true,force:true})}
},24000);

test('account cooldown revalidates from a later successful Desktop text evaluation, persists evidence and never probes by sending',async()=>{
 const seed='account-revalidation',moves=fastSolution(seed);
 let limited=true;
 const mock=await fakeDesktop((res,send)=>{
  if(limited){event(res,{type:'error',code:'rate_limit',message:'Arena is rate-limiting this account',wait:1980});res.end();return}
  done(res,send,fastReply(send,moves));
 });
 const dir=mkdtempSync(join(tmpdir(),'cube-revalidation-')),dbPath=join(dir,'arena.sqlite');
 const ctx=createServer({store:openStore(dbPath),desktop:new ArenaDesktop(mock.port)});
 const realNow=Date.now.bind(Date);
 try{
  const p=await ctx.autoplay.sync(),cfg={title:'Revalidation',participantIds:p.ids.slice(0,2),format:'single',seed,settings:{...fastSettings,parallel:1}};
  const first=ctx.cubeRaces.create(cfg);ctx.cubeRaces.start(first.id);
  await expect.poll(()=>ctx.cubeRaces.get(first.id).status,{timeout:8000}).toBe('interrupted');
  const lane=ctx.cubeRaces.get(first.id).rounds[0].lanes.find(l=>l.requests===1)!;
  const draft=ctx.cubeRaces.create(cfg),check='/api/v1/cube-races/'+draft.id+'/check-limits';
  const observed=lane.rateObservedAt!;
  const usage=(ts:number,remaining:number,account='test-account',modality='chat',events:object[]=[])=>{
   const entry={ts:ts/1000,remaining,reset:Math.ceil(lane.rateUntil!/1000)};
   mock.setUsage({current_account:account,live:{[account]:{...entry,bucket:'evaluation',modality,email:'fixture'}},buckets:{[account]:{evaluation:entry}},events});
  };
  vi.spyOn(Date,'now').mockImplementation(()=>realNow()+5000);
  for(const [ts,remaining,account,modality] of [[observed-1000,10,'test-account','chat'],[observed+2000,0,'test-account','chat'],[observed+2000,10,'other-account','chat'],[observed+2000,10,'test-account','image']] as const){
   usage(ts,remaining,account,modality);
   const r=await ctx.app.inject({method:'POST',url:check});expect(r.statusCode).toBe(200);expect(r.json().startCooldowns).toHaveLength(2);
  }
  usage(observed+2000,10,'test-account','chat',[{account:'fixture',ts:Math.ceil((observed+3000)/1000)}]);
  expect((await ctx.app.inject({method:'POST',url:check})).json().startCooldowns).toHaveLength(2);
  usage(observed+2000,10);
  expect((await ctx.app.inject({method:'POST',url:check})).json().startCooldowns).toEqual([]);
  expect(mock.turns).toHaveLength(1);expect(ctx.cubeRaces.get(draft.id).status).toBe('draft');
  await ctx.app.close();
  const reopened=createServer({store:openStore(dbPath),desktop:new ArenaDesktop(mock.port)});
  try{
   expect(reopened.cubeRaces.get(draft.id).startCooldowns).toEqual([]);
   limited=false;const started=await reopened.app.inject({method:'POST',url:'/api/v1/cube-races/'+draft.id+'/start',payload:{}});
   expect(started.statusCode,started.body).toBe(202);
   await expect.poll(()=>reopened.cubeRaces.get(draft.id).status,{timeout:8000}).toBe('completed');
   expect(mock.turns).toHaveLength(3);
   expect(reopened.cubeRaces.get(first.id).rounds[0].lanes.find(l=>l.requests===1)?.rateUntil).toBe(lane.rateUntil);
  }finally{vi.restoreAllMocks();await reopened.app.close()}
 }finally{vi.restoreAllMocks();await ctx.app.close().catch(()=>{});await mock.close();rmSync(dir,{recursive:true,force:true})}
},24000);

test('legacy zero-send cube cache is cleared by a verified chess response, not by changing account or merely checking status',async()=>{
 let cubeLimited=true;
 const seed='legacy-chess-recovery',moves=fastSolution(seed);
 const mock=await fakeDesktop((res,send)=>{
  if(send.message.includes('FACELETS:')){
   if(cubeLimited){event(res,{type:'error',code:'rate_limit',message:'Arena is rate-limiting this account',wait:1980});res.end();return}
   done(res,send,fastReply(send,moves));return;
  }
  done(res,send,'DECISION_ID: '+decisionId(send)+'\nACTION: {"type":"resign"}');
 });
 const directory=mkdtempSync(join(tmpdir(),'cube-legacy-chess-')),dbPath=join(directory,'arena.sqlite');
 const store=openStore(dbPath),ctx=createServer({store,desktop:new ArenaDesktop(mock.port)});
 try{
  const p=await ctx.autoplay.sync(),cfg={title:'Legacy',participantIds:p.ids.slice(0,2),format:'single',seed,settings:{...fastSettings,parallel:1}};
  const first=ctx.cubeRaces.create(cfg);ctx.cubeRaces.start(first.id);
  await expect.poll(()=>ctx.cubeRaces.get(first.id).status,{timeout:8000}).toBe('interrupted');
  const legacy=ctx.cubeRaces.get(first.id),until=legacy.rounds[0].lanes[0].rateUntil!;
  // Simulate the original v2 export: no observation metadata or account
  // fingerprint, four cached denials with no newly dispatched request.
  for(const lane of legacy.rounds[0].lanes){
   delete lane.rateObservedAt;delete lane.rateAccountKey;delete lane.rateOrigin;
   lane.requests=0;lane.rateRetries=0;lane.activeMs=0;
  }
  store.run('UPDATE cube_races SET payload=? WHERE id=?',JSON.stringify(legacy),first.id);
  await ctx.app.close();
  const reopened=createServer({store:openStore(dbPath),desktop:new ArenaDesktop(mock.port)});
  try{
   const draft=reopened.cubeRaces.create(cfg);
   expect(draft.startCooldowns?.map(c=>c.until)).toEqual([until,until]);
   expect((await reopened.cubeRaces.refreshLimits(draft.id)).startCooldowns).toHaveLength(2);
   expect(mock.turns).toHaveLength(1);
   // Status and old evidence alone cannot clear the cached denial.
   expect(reopened.cubeRaces.noteDesktopSuccess('test-account',legacy.rounds[0].finishedAt!-1)).toBe(false);
   const duel=reopened.arena.createHumanMatch({game:'chess',opponentId:p.ids[0],side:1,automatic:true,bestOf:1});
   reopened.autoplay.start(duel.id);
   await expect.poll(()=>reopened.autoplay.status(duel.id)?.phase,{timeout:8000}).toBe('completed');
   expect(mock.turns).toHaveLength(2);
   expect(reopened.cubeRaces.get(draft.id).startCooldowns).toEqual([]);
   cubeLimited=false;reopened.cubeRaces.start(draft.id);
   await expect.poll(()=>reopened.cubeRaces.get(draft.id).status,{timeout:8000}).toBe('completed');
   expect(mock.turns).toHaveLength(4);
   // A fresh provider refusal remains authoritative even after revalidation.
   cubeLimited=true;
   const again=reopened.cubeRaces.create(cfg);reopened.cubeRaces.start(again.id);
   await expect.poll(()=>reopened.cubeRaces.get(again.id).status,{timeout:8000}).toBe('interrupted');
   const blocked=reopened.cubeRaces.create(cfg);
   expect(blocked.startCooldowns).toHaveLength(2);
   expect(mock.turns).toHaveLength(5);
  }finally{await reopened.app.close()}
 }finally{await ctx.app.close().catch(()=>{});await mock.close();rmSync(directory,{recursive:true,force:true})}
},30000);

test('successful chess evidence does not remove daily, model or unknown restrictions',async()=>{
 for(const [message,scope] of [['Daily usage limit reached','daily'],['That model is rate-limited','model'],['Rate limit','unknown']] as const){
  const mock=await fakeDesktop(res=>{event(res,{type:'error',code:'rate_limit',message,wait:1980});res.end()});
  const ctx=createServer({store:openStore(':memory:'),desktop:new ArenaDesktop(mock.port)});
  try{
   const p=await ctx.autoplay.sync(),cfg={title:'Protected limit',participantIds:p.ids.slice(0,2),format:'single',settings:{...fastSettings,parallel:1}};
   const first=ctx.cubeRaces.create(cfg);ctx.cubeRaces.start(first.id);
   await expect.poll(()=>ctx.cubeRaces.get(first.id).status,{timeout:8000}).toBe('interrupted');
   const draft=ctx.cubeRaces.create(cfg);
   const before=draft.startCooldowns;
   expect(before?.length).toBeGreaterThan(0);
   expect(before?.every(c=>c.scope===scope)).toBe(true);
   expect(ctx.cubeRaces.noteDesktopSuccess('test-account',Date.now())).toBe(false);
   expect(ctx.cubeRaces.get(draft.id).startCooldowns).toEqual(before);
  }finally{await ctx.app.close();await mock.close()}
 }
},30000);

const soloSettings={mode:'solo',difficulty:2,requestSeconds:5,parallel:1,pacingMs:500};
test('solo exceeds 24 requests and 400 moves, honors no five-second game deadline, and stores the complete elapsed timeline',async()=>{
 const seed='solo-long-solve',scramble=cubeScramble(seed,1,2),finish=scramble.toReversed().map(inverse);
 const face=['R','U','F','D','L','B'].find(f=>[1,2,3,4].every(n=>!cubeFromMoves([...scramble,...Array(n).fill(f)]).solved()))!;
 expect(face).toBeDefined();
 const repeat=Array(20).fill(face);
 const mock=await fakeDesktop((res,send,index)=>{
  const moves=index<25?repeat:finish;
  if(index===0)setTimeout(()=>done(res,send,fastReply(send,moves)),5300);
  else done(res,send,fastReply(send,moves));
 });
 const directory=mkdtempSync(join(tmpdir(),'cube-solo-long-')),dbPath=join(directory,'arena.sqlite');
 const ctx=createServer({store:openStore(dbPath),desktop:new ArenaDesktop(mock.port)});
 try{
  const p=await ctx.autoplay.sync(),race=ctx.cubeRaces.create({title:'Unlimited',participantIds:p.ids.slice(0,1),format:'single',limitSeconds:null,seed,settings:soloSettings});
  expect(race).toMatchObject({limitSeconds:null,rulesVersion:'cubic-solo-v1'});
  ctx.cubeRaces.start(race.id);
  await expect.poll(()=>ctx.cubeRaces.get(race.id).status,{timeout:27000}).toBe('completed');
  const result=ctx.cubeRaces.get(race.id),lane=result.rounds[0].lanes[0];
  expect(lane).toMatchObject({status:'solved',requests:26,progress:54,invalidReplies:0,timeouts:0});
  expect(lane.moves).toEqual([...Array.from({length:25},()=>repeat).flat(),...finish]);
  expect(lane.moves.length).toBeGreaterThan(400);
  expect(lane.elapsedMs).toBeGreaterThan(5300);expect(lane.timeMs).toBe(lane.elapsedMs);
  expect(lane.elapsedSince).toBeUndefined();expect(lane.timeline).toHaveLength(26);
  expect(lane.timeline![0].atMs).toBeGreaterThanOrEqual(5200);
  expect(lane.timeline!.slice(0,25).map(p=>p.moveCount)).toEqual(Array.from({length:25},(_,i)=>(i+1)*20));
  expect(lane.timeline!.every((p,i,all)=>!i||p.atMs>=all[i-1].atMs)).toBe(true);
  expect(cubeReplayMoveCount(lane.timeline!,lane.elapsedMs!)).toBe(lane.moves.length);
  expect(result.standings[0]).toMatchObject({solved:1,rank:null});
  expect(mock.stops).toHaveLength(0);expect(mock.turns).toHaveLength(26);
  expect(mock.turns.every(t=>!t.message.includes('REMAINING_MS')&&!t.message.includes('REQUEST_DEADLINE_MS')&&!t.message.includes(seed))).toBe(true);
  expect(mock.turns[25].message).toContain('TOTAL_APPLIED_MOVES: 500');
  await ctx.app.close();
  const reopened=createServer({store:openStore(dbPath)});
  try{expect(reopened.cubeRaces.get(race.id)).toEqual(result)}finally{await reopened.app.close()}
 }finally{await ctx.app.close().catch(()=>{});await mock.close();rmSync(directory,{recursive:true,force:true})}
},35000);

test('stop and resume the same solo state after restart: time freezes, new isolated chat, full history remains',async()=>{
 const seed='solo-resume',scramble=cubeScramble(seed,1,2);
 const firstMove=['R','U','F','D','L','B'].find(m=>!cubeFromMoves([...scramble,m]).solved())!;
 const finish=[...scramble,firstMove].toReversed().map(inverse);
 const mock=await fakeDesktop((res,send,index)=>{
  if(index===0)done(res,send,fastReply(send,[firstMove]));
  else if(index===1)event(res,{type:'reasoning',text:'Still thinking'});
  else done(res,send,fastReply(send,[...finish,'R'])); // extra turn after first solved state must not be applied
 });
 const directory=mkdtempSync(join(tmpdir(),'cube-solo-resume-')),dbPath=join(directory,'arena.sqlite');
 const ctx=createServer({store:openStore(dbPath),desktop:new ArenaDesktop(mock.port)});
 try{
  const p=await ctx.autoplay.sync(),race=ctx.cubeRaces.create({title:'Resume solo',participantIds:p.ids.slice(0,1),format:'single',seed,settings:soloSettings});
  ctx.cubeRaces.start(race.id);
  await expect.poll(()=>mock.turns.length,{timeout:6000}).toBe(2);
  ctx.cubeRaces.stop(race.id);
  await expect.poll(()=>ctx.cubeRaces.get(race.id).status,{timeout:6000}).toBe('cancelled');
  const saved=ctx.cubeRaces.get(race.id),stopped=saved.rounds[0].lanes[0];
  expect(stopped).toMatchObject({status:'cancelled',moves:[firstMove],requests:2});
  expect(stopped.elapsedSince).toBeUndefined();expect(stopped.timeline).toHaveLength(1);
  expect(mock.stops).toHaveLength(1);
  await ctx.app.close();
  const reopened=createServer({store:openStore(dbPath),desktop:new ArenaDesktop(mock.port)});
  try{
   await new Promise(r=>setTimeout(r,1000));
   const idle=reopened.cubeRaces.get(race.id);
   expect(cubeElapsedMs(idle.rounds[0].lanes[0])).toBe(stopped.elapsedMs);
   reopened.cubeRaces.start(race.id);
   await expect.poll(()=>reopened.cubeRaces.get(race.id).status,{timeout:8000}).toBe('completed');
   const result=reopened.cubeRaces.get(race.id),lane=result.rounds[0].lanes[0];
   expect(result.rounds).toHaveLength(1);
   expect(result.rounds[0].initial).toEqual(saved.rounds[0].initial);
   expect(lane.status).toBe('solved');expect(lane.progress).toBe(54);expect(lane.requests).toBe(3);
   expect(lane.moves[0]).toBe(firstMove);expect(cubeFromMoves([...scramble,...lane.moves]).solved()).toBe(true);
   expect(lane.timeline![0]).toEqual(stopped.timeline![0]);expect(lane.timeline).toHaveLength(2);
   expect(lane.elapsedMs).toBeGreaterThanOrEqual(stopped.elapsedMs!);
   expect(lane.timeMs).toBe(lane.elapsedMs);
   expect(mock.turns[2].chat_id).not.toBe(mock.turns[1].chat_id);
   expect(mock.turns[2].message).toContain('FACELETS: '+JSON.stringify(cubeFacelets(cubeFromMoves([...scramble,firstMove]))));
   expect(mock.turns[2].message).toContain('TOTAL_APPLIED_MOVES: 1');
   expect(result.standings[0].rank).toBeNull();
  }finally{await reopened.app.close()}
 }finally{await ctx.app.close().catch(()=>{});await mock.close();rmSync(directory,{recursive:true,force:true})}
},20000);

test('consecutive malformed solo replies pause safely rather than DNF; resume permits a valid batch',async()=>{
 const seed='solo-invalid',moves=cubeScramble(seed,1,2).toReversed().map(inverse);
 const mock=await fakeDesktop((res,send,index)=>done(res,send,index<3?'not a valid move':fastReply(send,moves)));
 const ctx=createServer({store:openStore(':memory:'),desktop:new ArenaDesktop(mock.port)});
 try{
  const p=await ctx.autoplay.sync(),race=ctx.cubeRaces.create({title:'Invalid then resume',participantIds:p.ids.slice(0,1),format:'single',seed,settings:soloSettings});
  ctx.cubeRaces.start(race.id);
  await expect.poll(()=>ctx.cubeRaces.get(race.id).status,{timeout:8000}).toBe('interrupted');
  const stopped=ctx.cubeRaces.get(race.id).rounds[0].lanes[0];
  expect(stopped).toMatchObject({status:'error',errorCode:'INVALID_REPLY',requests:3,invalidReplies:3,moves:[]});
  expect(stopped.timeline).toEqual([]);
  ctx.cubeRaces.start(race.id);
  await expect.poll(()=>ctx.cubeRaces.get(race.id).status,{timeout:8000}).toBe('completed');
  const lane=ctx.cubeRaces.get(race.id).rounds[0].lanes[0];
  expect(lane).toMatchObject({status:'solved',requests:4,invalidReplies:3,progress:54});
  expect(lane.timeline).toHaveLength(1);
 }finally{await ctx.app.close();await mock.close()}
},18000);
