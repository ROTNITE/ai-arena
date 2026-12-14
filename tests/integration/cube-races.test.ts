import {expect,test} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createServer} from '../../apps/server/src/api.js';
import {openStore} from '../../apps/server/src/db/store.js';
import {ArenaDesktop} from '../../apps/server/src/transport/desktop.js';
import {ChatApis} from '../../apps/server/src/transport/chat-api.js';
import {chatProfiles} from '../../packages/shared/src/chat-profiles.js';
import {cubeScramble,cubeFromMoves,cubeFromBoard,cubeFacelets,type CubeRace,type CubeStanding} from '../../packages/core/src/cube-race.js';
import {inverse} from '../../packages/core/src/cubic-engine.js';
import {fakeDesktop,done,decisionId,type Send} from '../fixtures/arena-desktop-mock.js';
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
