import {expect,test} from 'vitest';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,writeFileSync,chmodSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createServer} from '../../apps/server/src/api.js';
import {openStore} from '../../apps/server/src/db/store.js';
import {ArenaDesktop} from '../../apps/server/src/transport/desktop.js';
import {fakeDesktop,done,decisionId} from '../fixtures/arena-desktop-mock.js';
import {Stockfish} from '../../apps/server/src/analysis/stockfish.js';
import {games} from '../../packages/core/src/registry.js';
import {engineProfiles} from '../../packages/shared/src/engine-profiles.js';
const dprofiles=engineProfiles.filter(p=>p.game==='draughts');
const chessInput={game:'chess' as const,seats:['a','b'] as [string,string],result:{status:'ongoing' as const},board:{fen:'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1'}};
test('engine catalogue idempotent; binding cannot be forged; incompatible games rejected; human and engine both play through judge',async()=>{
 const ctx=createServer({store:openStore(':memory:')});
 try{
  const list=ctx.arena.importEngines(engineProfiles.map(p=>p.id));expect(list.created).toBe(16);
  expect(ctx.arena.importEngines(engineProfiles.map(p=>p.id))).toEqual({...list,created:0});
  expect(()=>ctx.arena.saveParticipant({engineId:dprofiles[0].id},list.ids[0])).toThrow();
  const opponentId=list.ids[8+5];
  expect(()=>ctx.arena.createHumanMatch({game:'chess',opponentId,side:0})).toThrow();
  const match=ctx.arena.createHumanMatch({game:'draughts',opponentId,side:1,bestOf:1});
  expect(match.tournament.humanAutomatic).toBe(true);const d=ctx.arena.currentDecision(match.id)!;
  expect(()=>ctx.arena.submit(d.id,{matchId:match.id,expectedRevision:0,clientRequestId:randomUUID(),rawResponse:'DECISION_ID: '+d.id+'\nACTION: {"type":"move","path":["a3","b4"]}'})).toThrow('Ходы локального движка');
  expect((await ctx.app.inject('/api/v1/matches/'+match.id+'/current-decision')).json()).toBeNull();
  ctx.autoplay.start(match.id);
  await expect.poll(()=>ctx.arena.match(match.id).session?.revision,{timeout:8000}).toBe(1);
  const human=ctx.arena.match(match.id).humanPlay!,current=ctx.arena.currentDecision(match.id)!;
  const action=human.legal!.choices!.find(a=>(a as {type:string}).type==='move') as Record<string,unknown>;
  expect(ctx.arena.submitHuman(current.id,{matchId:match.id,expectedRevision:current.revision,clientRequestId:randomUUID(),action}).accepted).toBe(true);
  await expect.poll(()=>ctx.arena.match(match.id).session?.revision,{timeout:8000}).toBe(3);
  ctx.autoplay.stop(match.id);
 }finally{await ctx.app.close()}
});
test('manual model can face an engine without a Desktop connection and cannot impersonate it',async()=>{
 const ctx=createServer({store:openStore(':memory:')});
 try{
  const engine=ctx.arena.importEngines([dprofiles[1].id]).ids[0],model=ctx.arena.saveParticipant({displayName:'Manual test',model:'manual test'});
  const match=ctx.arena.createCustomMatch({title:'Manual against engine',game:'draughts',entrants:[engine,model.id],seed:'manual-v-engine'});
  const playManual=()=>{
   const d=ctx.arena.currentDecision(match.id)!;
   return ctx.arena.submit(d.id,{matchId:match.id,clientRequestId:randomUUID(),expectedRevision:d.revision,sourceConfirmed:true,chatUsed:'Fixture chat',rawResponse:'DECISION_ID: '+d.id+'\nACTION: {"type":"resign"}'});
  };
  const isEngine=()=>ctx.arena.match(match.id).participants.some(p=>p.engineId&&p.entrantId===ctx.arena.currentDecision(match.id)?.actor);
  if(isEngine()){
   expect((await ctx.app.inject({method:'POST',url:'/api/v1/matches/'+match.id+'/engine/turn'})).statusCode).toBe(200);
   expect(ctx.arena.match(match.id).session?.revision).toBe(1);
  }else{
   expect((await ctx.app.inject({method:'POST',url:'/api/v1/matches/'+match.id+'/engine/turn'})).statusCode).toBe(409);
  }
  expect(playManual().accepted).toBe(true);
  expect(ctx.arena.rankings('draughts')).toHaveLength(0);
 }finally{await ctx.app.close()}
});
test.skipIf(process.platform==='win32')('UCI adapter accepts only exact bestmove, handles timeout/abort and never waits on stale analysis',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'uci-engine-')),path=join(dir,'stockfish-fixture');
 writeFileSync(path,'#!/usr/bin/env node\n'+
 "const rl=require('node:readline').createInterface({input:process.stdin});rl.on('line',s=>{if(s==='uci')console.log('id name Stockfish Fixture\\noption name UCI_ShowWDL type check default false\\nuciok');else if(s==='isready')console.log('readyok');else if(s.startsWith('go ')){for(let i=0;i<300;i++)console.log('info depth 1 nodes '+i);console.log('bestmove e2e4 ponder e7e5');}});");
 chmodSync(path,0o755);
 try{const sf=new Stockfish(path);expect(await sf.choose(chessInput,0,50,new AbortController().signal)).toBe('e2e4');
  const controller=new AbortController();controller.abort();await expect(sf.choose(chessInput,20,50,controller.signal)).rejects.toBeDefined();
 }finally{rmSync(dir,{recursive:true,force:true})}
});
test.skipIf(process.env.AI_ARENA_TEST_STOCKFISH!=='1')('real Stockfish UCI produces a legal move at each of eight strength settings',async()=>{
 const state=games.chess.createInitialState({playerIds:['a','b'],seed:'stockfish-test',config:{}}),legal=games.chess.getLegalActions(state,'a').choices!;
 const moves=legal.filter(a=>(a as {type:string}).type==='move').map(a=>{const m=a as {from:string;to:string;promotion?:string};return m.from+m.to+(m.promotion??'')});
 for(const p of engineProfiles.filter(p=>p.game==='chess')){
  expect(moves).toContain(await new Stockfish().choose(chessInput,p.skill,p.ms,new AbortController().signal));
 }
},30000);

test('local Russian draughts engine plays against an automatic Desktop model using the same referee',async()=>{
 let turn=0;
 const mock=await fakeDesktop((res,send)=>{
  const first=turn++===0;
  const response=first&&/^TURN: 1$/m.test(send.message)?{type:'move',path:['a3','b4']}:{type:'resign'};
  done(res,send,'DECISION_ID: '+decisionId(send)+'\nACTION: '+JSON.stringify(response));
 });
 const ctx=createServer({store:openStore(':memory:'),desktop:new ArenaDesktop(mock.port)});
 try{
  const model=(await ctx.autoplay.sync()).ids[0],engine=ctx.arena.importEngines([dprofiles[2].id]).ids[0];
  const match=ctx.arena.createCustomMatch({title:'Engine vs Desktop',game:'draughts',entrants:[engine,model]});
  ctx.autoplay.start(match.id);
  await expect.poll(()=>ctx.autoplay.status(match.id)?.phase,{timeout:10000}).toBe('completed');
  const result=ctx.arena.match(match.id);
  expect(result.session?.revision??0).toBeGreaterThanOrEqual(2);
  expect(mock.turns.length).toBeGreaterThanOrEqual(1);
  expect(ctx.arena.rankings('draughts')).toHaveLength(0);
 }finally{await ctx.app.close();await mock.close()}
});
test.skipIf(process.env.AI_ARENA_TEST_STOCKFISH!=='1')('real Stockfish is an automatic human chess opponent through the authoritative server',async()=>{
 const ctx=createServer({store:openStore(':memory:')});
 try{
  const id=ctx.arena.importEngines([engineProfiles[7].id]).ids[0],match=ctx.arena.createHumanMatch({game:'chess',opponentId:id,side:1,bestOf:1});
  ctx.autoplay.start(match.id);
  await expect.poll(()=>ctx.arena.match(match.id).session?.revision,{timeout:12000}).toBe(1);
  expect(ctx.arena.match(match.id).humanPlay?.legal?.choices?.length??0).toBeGreaterThan(0);
  expect(ctx.arena.match(match.id).participants.some(p=>p.engineId===engineProfiles[7].id)).toBe(true);
 }finally{await ctx.app.close()}
},18000);
