import { randomUUID } from 'node:crypto';
import { mkdtempSync,rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect,test } from 'vitest';
import { Arena } from '../../apps/server/src/services/arena.js';
import { createServer } from '../../apps/server/src/api.js';
import { openStore } from '../../apps/server/src/db/store.js';
import { ArenaDesktop } from '../../apps/server/src/transport/desktop.js';
import { decisionId,done,event,fakeDesktop,type Send } from '../fixtures/arena-desktop-mock.js';
import type { ChessTimeControl } from '../../packages/core/src/chess-clock.js';

const blitz:ChessTimeControl={baseSeconds:180,incrementSeconds:2};
const move=(uci:string)=>({type:'move',from:uci.slice(0,2),to:uci.slice(2,4)});
function human(arena:Arena,id:string,action:Record<string,unknown>,clientRequestId=randomUUID()){
  const d=arena.currentDecision(id)!;
  return arena.submitHuman(d.id,{matchId:id,expectedRevision:d.revision,clientRequestId,action});
}
function model(arena:Arena,id:string,action:Record<string,unknown>){
  const d=arena.currentDecision(id)!;
  return arena.submit(d.id,{clientRequestId:randomUUID(),expectedRevision:d.revision,matchId:id,rawResponse:'DECISION_ID: '+d.id+'\nACTION: '+JSON.stringify(action)});
}
function setup(arena:Arena,timeControl:ChessTimeControl=blitz,side:0|1=0,bestOf:1|3=1,agreedDraw=false){
  const opponent=arena.saveParticipant({displayName:'Fixture',model:'Fixture'});
  return arena.createHumanMatch({game:'chess',opponentId:opponent.id,side,bestOf,gameConfig:{timeControl,agreedDraw}});
}
const clock=(arena:Arena,id:string)=>arena.match(id).session!.chessClock!;

test('bank starts explicitly; accepted moves add only one increment, invalid attempts and copy consume time',()=>{
  let now=0;const store=openStore(':memory:');const arena=new Arena(store,()=>now);
  try{
    const match=setup(arena),id=match.id;
    expect(clock(arena,id)).toMatchObject({remainingMs:[180000,180000],started:false,running:false});
    now=10000;
    expect(clock(arena,id).remainingMs).toEqual([180000,180000]);
    expect(()=>human(arena,id,move('e2e4'))).toThrow('запустите шахматные часы');
    arena.startChessClock(id);now+=1250;
    const d=arena.currentDecision(id)!,req={matchId:id,expectedRevision:0,clientRequestId:randomUUID(),action:move('e2e4')};
    expect(arena.submitHuman(d.id,req).accepted).toBe(true);
    expect(clock(arena,id)).toMatchObject({remainingMs:[180750,180000],activeSeat:1});
    expect(arena.submitHuman(d.id,req).accepted).toBe(true);
    expect(clock(arena,id).remainingMs).toEqual([180750,180000]);
    now+=2000;
    const copy=arena.copyMark(arena.currentDecision(id)!.id);
    expect(copy.decision?.packet.text).toContain('YOUR_REMAINING_MS: 178000');
    expect(copy.decision?.packet.text).toContain('WHITE_REMAINING_MS: 180750');
    expect(copy.decision?.packet.text).toContain('TRANSPORT: MANUAL_TEXT');
    now+=500;
    expect(model(arena,id,move('e7e4'))).toMatchObject({accepted:false,code:'ILLEGAL_ACTION',remaining:1});
    now+=500;
    expect(arena.currentDecision(id)?.correction).toContain('YOUR_REMAINING_MS: 177000');
    expect(model(arena,id,move('d7d5')).accepted).toBe(true);
    expect(clock(arena,id)).toMatchObject({remainingMs:[180750,179000],activeSeat:0});
    now+=100;
    expect(human(arena,id,move('e4d5')).accepted).toBe(true);
    expect(arena.match(id).session?.captured).toEqual([['p'],[]]);
    expect(model(arena,id,move('d8d5')).accepted).toBe(true);
    expect(arena.match(id).session?.captured).toEqual([['p'],['P']]);
    expect(arena.replay(match.session!.id).chessCaptureFrames?.[3]).toEqual([['p'],[]]);
    expect(arena.rankings()).toEqual([]);
  }finally{store.db.close();}
});

test('manual copy starts first model clock; draw offers do not mint increment',()=>{
  let now=0;const store=openStore(':memory:');const arena=new Arena(store,()=>now);
  try{
    const match=setup(arena,blitz,1,1,true),id=match.id;
    const d=arena.currentDecision(id)!;
    const copied=arena.copyMark(d.id);
    expect(copied.decision?.packet.text).toContain('Часы уже идут');
    expect(clock(arena,id).running).toBe(true);
    now=1000;expect(model(arena,id,{type:'offer_draw'}).accepted).toBe(true);
    expect(clock(arena,id)).toMatchObject({remainingMs:[179000,180000],activeSeat:1});
    now=2000;expect(human(arena,id,{type:'decline_draw'}).accepted).toBe(true);
    expect(clock(arena,id)).toMatchObject({remainingMs:[179000,179000],activeSeat:0});
  }finally{store.db.close();}
});

test('flag at exact boundary rejects late move and records one normal result; next BO3 game resets bank',()=>{
  let now=0;const store=openStore(':memory:');const arena=new Arena(store,()=>now);
  try{
    const match=setup(arena,{baseSeconds:15,incrementSeconds:1},0,3),id=match.id;
    arena.startChessClock(id);now=15000;
    expect(human(arena,id,move('e2e4'))).toMatchObject({accepted:false,code:'CHESS_FLAG_FALL'});
    expect(arena.match(id).session?.result).toMatchObject({status:'win',reasonCode:'CHESS_FLAG_FALL'});
    expect(arena.match(id).session?.revision).toBe(1);
    expect(clock(arena,id)).toMatchObject({remainingMs:[0,15000],running:false});
    expect(arena.expireChessClock(id)).toBe(false);
    arena.tickChessClocks();expect(arena.match(id).events).toHaveLength(1);
    expect(arena.match(id).status).toBe('IN_PROGRESS');
    const next=arena.startMatch(id);
    expect(next.session?.gameIndex).toBe(2);
    expect(next.humanPlay?.seat).toBe(1);
    expect(clock(arena,id)).toMatchObject({remainingMs:[15000,15000],started:false,activeSeat:0});
  }finally{store.db.close();}
});

test('watchdog can flag without any submission; paused and recovered clocks do not charge downtime',()=>{
  let now=0;const store=openStore(':memory:');let arena=new Arena(store,()=>now);
  try{
    const match=setup(arena,{baseSeconds:15,incrementSeconds:0}),id=match.id;
    arena.startChessClock(id);now=1000;arena.tickChessClocks();
    now=1800;arena.matchStatus(id,false);expect(clock(arena,id).remainingMs).toEqual([13200,15000]);
    now=50000;expect(clock(arena,id).remainingMs).toEqual([13200,15000]);
    arena.matchStatus(id,true);now+=1000;arena.tickChessClocks();
    expect(clock(arena,id).remainingMs).toEqual([12200,15000]);
    now+=20000;arena=new Arena(store,()=>now);
    expect(arena.match(id).status).toBe('PAUSED');expect(clock(arena,id).remainingMs).toEqual([12200,15000]);
    arena.matchStatus(id,true);now+=12200;arena.tickChessClocks();
    expect(arena.match(id).session?.result).toMatchObject({reasonCode:'CHESS_FLAG_FALL'});
    expect(arena.match(id).status).toBe('COMPLETED');
  }finally{store.db.close();}
});

test('stage bonus only on each side completing its own move count; clocks are separate from legacy ratings',()=>{
  let now=0;const store=openStore(':memory:');const arena=new Arena(store,()=>now);
  try{
    const control={baseSeconds:60,incrementSeconds:1,stage:{afterMoves:10,bonusSeconds:30}};
    const match=setup(arena,control),id=match.id;
    arena.startChessClock(id);
    // Use a legal deterministic sequence with no repetition.
    const moves=['e2e4','e7e5','g1f3','b8c6','f1b5','a7a6','b5a4','g8f6','e1g1','f8e7','f1e1','b7b5','a4b3','d7d6','c2c3','e8g8','h2h3','c6a5','b3c2','c7c5'];
    for(const [i,uci] of moves.entries()){
      now+=100;
      expect((i%2===0?human:model)(arena,id,move(uci)).accepted,uci).toBe(true);
      if(i===18)expect(clock(arena,id).remainingMs).toEqual([99000,68100]);
    }
    expect(clock(arena,id).remainingMs).toEqual([99000,99000]);
    const people=['Model A','Model B'].map(name=>arena.saveParticipant({displayName:name,model:name}));
    for(const cfg of [{},{timeControl:blitz}]){
      const duel=arena.createCustomMatch({title:'rating',game:'chess',format:'round_robin',entrants:people.map(p=>p.id),gameConfig:cfg});
      if('timeControl' in cfg)arena.startChessClock(duel.id);
      expect(model(arena,duel.id,{type:'resign'}).accepted).toBe(true);
    }
    expect(new Set(arena.rankings('chess').map(row=>row.mode)).size).toBe(2);
  }finally{store.db.close();}
});

const answer=(send:Send,uci:string)=>'DECISION_ID: '+decisionId(send)+'\nACTION: '+JSON.stringify(move(uci));
test('Desktop timed human duel sends current remaining time, never calls model on human turn, and applies increment',async()=>{
  let now=0;const mock=await fakeDesktop((res,send)=>{now+=4000;done(res,send,answer(send,'e7e5'));});
  const {arena,autoplay,app}=createServer({store:openStore(':memory:'),desktop:new ArenaDesktop(mock.port),clockNow:()=>now});
  try{
    const opponentId=(await autoplay.sync()).ids[0];
    const match=arena.createHumanMatch({game:'chess',opponentId,side:0,automatic:true,gameConfig:{timeControl:blitz}});
    autoplay.start(match.id,{profile:'fast'});
    await expect.poll(()=>autoplay.status(match.id)?.phase).toBe('human_turn');
    expect(clock(arena,match.id).running).toBe(true);expect(mock.turns).toHaveLength(0);
    now=1200;expect(human(arena,match.id,move('e2e4')).accepted).toBe(true);
    await expect.poll(()=>arena.match(match.id).session?.revision).toBe(2);
    expect(mock.turns).toHaveLength(1);
    expect(mock.turns[0].message).toContain('WHITE_REMAINING_MS: 180800');
    expect(mock.turns[0].message).toContain('YOUR_REMAINING_MS: 180000');
    expect(mock.turns[0].message).toContain('TRANSPORT: AUTOMATIC');
    expect(mock.turns[0].message.match(/\[CHESS_CLOCK\]/g)).toHaveLength(1);
    expect(clock(arena,match.id).remainingMs).toEqual([180800,178000]);
  }finally{await app.close();await mock.close();}
});

test.each([['flag',15000],['cap',5000]] as const)('Desktop cancels a hung generation on %s and preserves judge result',async(kind,elapsed)=>{
  let now=0;
  const mock=await fakeDesktop(()=>{/* leave stream open until cancellation */});
  const {arena,autoplay,app}=createServer({store:openStore(':memory:'),desktop:new ArenaDesktop(mock.port),clockNow:()=>now});
  try{
    const opponentId=(await autoplay.sync()).ids[0];
    const control={baseSeconds:15,incrementSeconds:0,autoPauseSeconds:kind==='flag'?0:5};
    const match=arena.createHumanMatch({game:'chess',opponentId,side:1,automatic:true,gameConfig:{timeControl:control}});
    autoplay.start(match.id);await expect.poll(()=>mock.turns.length).toBe(1);
    now=elapsed;
    await expect.poll(()=>autoplay.status(match.id)?.phase).toBe(kind==='flag'?'completed':'paused');
    await expect.poll(()=>mock.stops.length).toBeGreaterThan(0);
    const session=arena.match(match.id).session!;
    expect(session.chessClock?.running).toBe(false);
    if(kind==='flag'){expect(session.result).toMatchObject({reasonCode:'CHESS_FLAG_FALL',winnerId:match.humanPlay!.actor});expect(session.revision).toBe(1);}
    else{expect(session.result.status).toBe('ongoing');expect(session.revision).toBe(0);expect(session.chessClock?.remainingMs).toEqual([10000,15000]);}
  }finally{await app.close();await mock.close();}
});

test('human verification freezes the clock and does not waste the model bank',async()=>{
  let now=0,resume=()=>{};
  const mock=await fakeDesktop((res,send)=>{event(res,{type:'challenge',kind:'cloudflare'});resume=()=>{event(res,{type:'challenge_done'});done(res,send,answer(send,'e2e4'));};});
  const {arena,autoplay,app}=createServer({store:openStore(':memory:'),desktop:new ArenaDesktop(mock.port),clockNow:()=>now});
  try{
    const opponentId=(await autoplay.sync()).ids[0];
    const match=arena.createHumanMatch({game:'chess',opponentId,side:1,automatic:true,gameConfig:{timeControl:{baseSeconds:15,incrementSeconds:1}}});
    autoplay.start(match.id);await expect.poll(()=>autoplay.status(match.id)?.phase).toBe('challenge');
    expect(clock(arena,match.id).running).toBe(false);
    now=60000;arena.tickChessClocks();
    expect(clock(arena,match.id).remainingMs).toEqual([15000,15000]);
    resume();await expect.poll(()=>arena.match(match.id).session?.revision).toBe(1);
    expect(clock(arena,match.id)).toMatchObject({remainingMs:[16000,15000],activeSeat:1,running:true});
  }finally{await app.close();await mock.close();}
});

test('symmetric delivery delay is consumed once across checkpoints, pause, invalid attempts and the hard flag',()=>{
  let now=0;const store=openStore(':memory:');const arena=new Arena(store,()=>now);
  try{
    const match=setup(arena,{baseSeconds:15,incrementSeconds:2,delaySeconds:3}),id=match.id;
    arena.startChessClock(id);now=1000;arena.tickChessClocks();
    expect(clock(arena,id)).toMatchObject({remainingMs:[15000,15000],delayRemainingMs:2000});
    now=1500;arena.matchStatus(id,false);
    expect(clock(arena,id).delayRemainingMs).toBe(1500);
    now=50000;arena.matchStatus(id,true);now+=1500;
    expect(clock(arena,id)).toMatchObject({remainingMs:[15000,15000],delayRemainingMs:0});
    now+=1000;expect(human(arena,id,move('e2e5')).accepted).toBe(false);
    expect(clock(arena,id)).toMatchObject({remainingMs:[14000,15000],delayRemainingMs:0});
    now+=1000;expect(human(arena,id,move('e2e4')).accepted).toBe(true);
    expect(clock(arena,id)).toMatchObject({remainingMs:[15000,15000],activeSeat:1,delayRemainingMs:3000});
    expect(arena.currentDecision(id)?.packet.text).toContain('TURN_DELAY_REMAINING_MS: 3000');
    now+=17999;arena.tickChessClocks();expect(clock(arena,id).remainingMs[1]).toBe(1);
    now+=1;arena.tickChessClocks();
    expect(arena.match(id).session?.result).toMatchObject({reasonCode:'CHESS_FLAG_FALL'});
  }finally{store.db.close();}
});

test('schema 5 upgrades in place and retains a legacy game with no free time',()=>{
  const directory=mkdtempSync(join(tmpdir(),'arena-clock-migrate-')),path=join(directory,'arena.sqlite');
  let store=openStore(path,5),now=0;
  try{
    const old=new Arena(store,()=>now),match=setup(old,blitz);
    old.startChessClock(match.id);now=1000;old.tickChessClocks();old.matchStatus(match.id,false);
    store.db.close();store=openStore(path);
    const recovered=new Arena(store,()=>now);
    expect(store.get<{user_version:number}>('PRAGMA user_version')?.user_version).toBe(6);
    expect(clock(recovered,match.id)).toMatchObject({remainingMs:[179000,180000],delayRemainingMs:0,running:false});
    expect(recovered.match(match.id).session?.revision).toBe(0);
    expect(store.db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  }finally{store.db.close();rmSync(directory,{recursive:true,force:true});}
});

test('manual quality clock expires without changing position, resets on explicit resume and never affects Elo',()=>{
  let now=0;const store=openStore(':memory:');const arena=new Arena(store,()=>now);
  try{
    const players=['Quality A','Quality B'].map(name=>arena.saveParticipant({displayName:name,model:name}));
    const m=arena.createCustomMatch({title:'Quality',game:'chess',entrants:players.map(p=>p.id),gameConfig:{timeControl:{mode:'per_move',baseSeconds:15,incrementSeconds:0,delaySeconds:3}}});
    const id=m.id,d=arena.currentDecision(id)!;arena.startChessClock(id);
    now=18000;expect(model(arena,id,move('e2e4'))).toMatchObject({accepted:false,code:'CHESS_MOVE_TIMEOUT'});
    expect(arena.match(id)).toMatchObject({status:'PAUSED',session:{revision:0,result:{status:'ongoing'}}});
    expect(arena.currentDecision(id)?.id).toBe(d.id);expect(arena.currentDecision(id)?.attempts).toBe(0);
    expect(arena.currentDecision(id)?.packet.text).toContain('PER_MOVE_UNRATED');
    arena.matchStatus(id,true);
    expect(clock(arena,id)).toMatchObject({remainingMs:[15000,15000],delayRemainingMs:0,running:true});
    now+=2000;expect(model(arena,id,move('e2e4')).accepted).toBe(true);
    expect(clock(arena,id)).toMatchObject({remainingMs:[13000,15000],delayRemainingMs:3000,activeSeat:1});
    expect(model(arena,id,{type:'resign'}).accepted).toBe(true);
    expect(arena.match(id).status).toBe('COMPLETED');
    expect(arena.rankings('chess')).toEqual([]);
  }finally{store.db.close();}
});

test('quality timeout retries the exact Desktop model once with fresh chat and no extra grace, then accepts its own move',async()=>{
  let now=0;
  const mock=await fakeDesktop((res,send,index)=>{if(index===1){now+=1000;done(res,send,answer(send,'e2e4'));}});
  const {arena,autoplay,app}=createServer({store:openStore(':memory:'),desktop:new ArenaDesktop(mock.port),clockNow:()=>now});
  try{
    const opponentId=(await autoplay.sync()).ids[0];
    const m=arena.createHumanMatch({game:'chess',opponentId,side:1,automatic:true,gameConfig:{timeControl:{mode:'per_move',baseSeconds:15,incrementSeconds:0,delaySeconds:3}}});
    autoplay.start(m.id,{profile:'fast'});await expect.poll(()=>mock.turns.length).toBe(1);
    now=18000;
    await expect.poll(()=>arena.match(m.id).session?.revision).toBe(1);
    await expect.poll(()=>autoplay.status(m.id)?.phase).toBe('human_turn');
    expect(mock.turns).toHaveLength(2);expect(mock.stops).toHaveLength(1);
    expect(mock.turns[1].model_id).toBe(mock.turns[0].model_id);
    expect(mock.turns[1].chat_id).not.toBe(mock.turns[0].chat_id);
    expect(decisionId(mock.turns[1])).toBe(decisionId(mock.turns[0]));
    expect(mock.turns[1].message).toContain('RETRY: 1');
    expect(mock.turns[1].message).toContain('TURN_DELAY_REMAINING_MS: 0');
    expect(clock(arena,m.id)).toMatchObject({remainingMs:[14000,15000],delayRemainingMs:3000,activeSeat:1});
    expect(arena.qualityRetryUsed(m.session!.id,0)).toBe(true);
    expect(arena.match(m.id).session?.result.status).toBe('ongoing');
  }finally{await app.close();await mock.close();}
});

test('quality timeout never loops retries or declares a winner, even after manual resume',async()=>{
  let now=0;
  const mock=await fakeDesktop(()=>{/* no completed response */});
  const {arena,autoplay,app}=createServer({store:openStore(':memory:'),desktop:new ArenaDesktop(mock.port),clockNow:()=>now});
  try{
    const opponentId=(await autoplay.sync()).ids[0];
    const m=arena.createHumanMatch({game:'chess',opponentId,side:1,automatic:true,gameConfig:{timeControl:{mode:'per_move',baseSeconds:15,incrementSeconds:0}}});
    autoplay.start(m.id);await expect.poll(()=>mock.turns.length).toBe(1);
    now=15000;await expect.poll(()=>mock.turns.length).toBe(2);
    now=30000;await expect.poll(()=>autoplay.status(m.id)?.phase).toBe('paused');
    expect(mock.turns).toHaveLength(2);
    expect(arena.match(m.id)).toMatchObject({status:'PAUSED',session:{revision:0,result:{status:'ongoing'}}});
    expect(arena.qualityRetryUsed(m.session!.id,0)).toBe(true);
    expect(arena.currentDecision(m.id)?.attempts).toBe(0);
    expect(arena.rankings()).toEqual([]);
    autoplay.start(m.id);await expect.poll(()=>mock.turns.length).toBe(3);
    now=45000;await expect.poll(()=>autoplay.status(m.id)?.phase).toBe('paused');
    expect(mock.turns).toHaveLength(3);expect(mock.stops).toHaveLength(3);
    expect(arena.match(m.id).session?.revision).toBe(0);
  }finally{await app.close();await mock.close();}
});
