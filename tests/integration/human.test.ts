import { randomUUID } from 'node:crypto';
import { expect, test } from 'vitest';
import { createServer } from '../../apps/server/src/api.js';
import { openStore } from '../../apps/server/src/db/store.js';
import { Arena } from '../../apps/server/src/services/arena.js';
import { gameIds, games } from '../../packages/core/src/registry.js';
import { requiresAutomaticOpponent } from '../../packages/shared/src/human-play.js';
import { extendedSmokeAction } from '../fixtures/extended-actions.js';
import { ChatApis, chatRequest } from '../../apps/server/src/transport/chat-api.js';
import { ArenaDesktop } from '../../apps/server/src/transport/desktop.js';
import { fakeDesktop } from '../fixtures/arena-desktop-mock.js';

test('human turn is judged without spending attempts and never affects model Elo', async () => {
  const { arena, app } = createServer({ store: openStore(':memory:') });
  try {
    const opponent = arena.saveParticipant({ displayName: 'Opponent', model: 'Fixture' });
    const match = arena.createHumanMatch({ opponentId: opponent.id, game: 'chess', side: 0 });
    const human = match.humanPlay!;
    expect(human.seat).toBe(0);
    expect(arena.participants().some(p => p.participantType === 'human')).toBe(false);
    const decision = human.decision!;
    const send = (action: object) => app.inject({ method: 'POST', url: '/api/v1/decisions/' + decision.id + '/human-action',
      payload: { matchId: match.id, expectedRevision: decision.revision, clientRequestId: randomUUID(), action } });
    expect((await send({type:'move',from:'e2',to:'e5'})).statusCode).toBe(422);
    expect(arena.currentDecision(match.id)?.attempts).toBe(0);
    expect((await send({type:'resign'})).statusCode).toBe(200);
    expect(arena.match(match.id).status).toBe('COMPLETED');
    expect(arena.rankings()).toEqual([]);
  } finally { await app.close(); }
});

test('hidden games require explicit consent for manual-only opponents', async () => {
  const { arena, app } = createServer({ store: openStore(':memory:') });
  try {
    const opponent = arena.saveParticipant({ displayName: 'Opponent', model: 'Fixture' });
    const result = await app.inject({method:'POST',url:'/api/v1/matches/human',payload:{opponentId:opponent.id,game:'holdem'}});
    expect(result.statusCode).toBe(422);
    expect(arena.matchList()).toEqual([]);
  } finally { await app.close(); }
});


const payload=(matchId:string,decision:{id:string;revision:number},action:unknown,requestId=randomUUID())=>({
  matchId, expectedRevision:decision.revision, clientRequestId:requestId, action:action as Record<string,unknown>,
});
const fleet=[['A1',4],['F1',3],['A3',3],['E3',2],['H3',2],['A5',2],['D5',1],['F5',1],['H5',1],['J5',1]]
  .map(([start,length])=>({start,length,direction:'H'}));

test.each(gameIds)('human/model duel smoke through actual referee: %s', game=>{
  const store=openStore(':memory:');
  try{
    const arena=new Arena(store);
    const opponent=arena.saveParticipant({displayName:'Fixture opponent',model:'Fixture opponent'});
    const created=arena.createHumanMatch({game,opponentId:opponent.id,side:0,manualRelay:requiresAutomaticOpponent(game)});
    const actor=created.humanPlay!.actor;
    expect(created.humanPlay!.seat).toBe(0);
    expect(created.tournament.seed).toBeUndefined();
    let humans=0,models=0;
    for(let i=0;i<12;i++){
      const match=arena.match(created.id),session=match.session!;
      const decision=arena.currentDecision(created.id);
      if(!decision)break;
      const row=store.get<{state:string}>('SELECT state FROM game_sessions WHERE id=?',session.id)!;
      const state=games[game].deserialize(JSON.parse(row.state));
      const legal=games[game].getLegalActions(state,decision.actor);
      const choices=legal.choices as {type:string}[]|undefined;
      const action=extendedSmokeAction(game,state,legal,i)??(game==='battleship'&&!choices?{type:'place_fleet',ships:fleet}:
        game==='holdem'?choices?.find(a=>a.type==='call'||a.type==='check')??choices?.[0]:
        choices?.find(a=>a.type!=='resign'));
      expect(action,game+' action '+i).toBeDefined();
      if(decision.actor===actor){
        humans++;
        expect(match.humanPlay?.decision?.id).toBe(decision.id);
        expect(arena.visibleDecision(created.id)).toBeNull();
        expect(arena.submitHuman(decision.id,payload(created.id,decision,action))).toMatchObject({accepted:true});
      }else{
        models++;
        expect(match.humanPlay?.decision).toBeUndefined();
        expect(arena.visibleDecision(created.id)?.id).toBe(decision.id);
        expect(arena.submit(decision.id,{...payload(created.id,decision,action),rawResponse:'DECISION_ID: '+decision.id+'\nACTION: '+JSON.stringify(action),sourceConfirmed:true,chatUsed:'Fixture'})).toMatchObject({accepted:true});
      }
      expect(arena.match(created.id).session?.revision).toBe(i+1);
    }
    expect(humans).toBeGreaterThan(0);
    expect(models).toBeGreaterThan(0);
    expect(arena.rankings()).toEqual([]);
    expect(store.db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  }finally{store.db.close();}
});

test('rejects wrong actor, persists human moves and handles retries idempotently', async()=>{
  const {arena,app}=createServer({store:openStore(':memory:')});
  try{
    const opponent=arena.saveParticipant({displayName:'Fixture',model:'Fixture'});
    const match=arena.createHumanMatch({game:'tictactoe',opponentId:opponent.id,side:0});
    const first=match.humanPlay!.decision!;
    const body=payload(match.id,first,{type:'place',cell:'A1'});
    const url='/api/v1/decisions/'+first.id+'/human-action';
    const send=()=>app.inject({method:'POST',url,payload:body});
    expect((await app.inject('/api/v1/matches/'+match.id+'/current-decision')).json()).toBeNull();
    const forged=await app.inject({method:'POST',url:'/api/v1/decisions/'+first.id+'/submit',payload:{
      clientRequestId:randomUUID(),expectedRevision:0,rawResponse:'DECISION_ID: '+first.id+'\nACTION: {"type":"place","cell":"B1"}'}});
    expect(forged.statusCode).toBe(409);
    expect((await send()).statusCode).toBe(200);
    expect((await send()).statusCode).toBe(200);
    expect(arena.match(match.id).session?.revision).toBe(1);
    const second=arena.currentDecision(match.id)!;
    expect((await app.inject({method:'POST',url:'/api/v1/decisions/'+second.id+'/human-action',payload:payload(match.id,second,{type:'place',cell:'B1'})})).statusCode).toBe(409);
    expect(arena.submit(second.id,{clientRequestId:randomUUID(),expectedRevision:1,rawResponse:'DECISION_ID: '+second.id+'\nACTION: {"type":"place","cell":"B1"}'}).accepted).toBe(true);
    arena.matchStatus(match.id,false);
    expect(arena.match(match.id).humanPlay?.decision).toBeUndefined();
    arena.matchStatus(match.id,true);
    expect(arena.match(match.id).humanPlay?.decision?.revision).toBe(2);
    expect(arena.replay(match.session!.id).events).toHaveLength(2);
  }finally{await app.close();}
});

test('automatic official API waits for human then sends only opponent decisions',async()=>{
  const requests:ReturnType<typeof chatRequest>[]=[];
  const mock:typeof fetch=async(_url,init)=>{
    const body=JSON.parse(String(init?.body)) as ReturnType<typeof chatRequest>;
    requests.push(body);
    const text=body.messages.at(-1)!.content, id=/^DECISION_ID: (.+)$/m.exec(text)![1], turn=Number(/^TURN: (\d+)$/m.exec(text)![1]);
    const raw='DECISION_ID: '+id+'\nACTION: '+JSON.stringify({type:'place',cell:turn===2?'B1':'B2'});
    const response=[{model:body.model,choices:[{index:0,delta:{content:raw}}]},{model:body.model,choices:[{index:0,delta:{},finish_reason:'stop'}]}];
    return new Response(response.map(row=>'data: '+JSON.stringify(row)+'\r\n\r\n').join('')+'data: [DONE]\r\n\r\n',{headers:{'Content-Type':'text/event-stream'}});
  };
  const {arena,app,autoplay}=createServer({store:openStore(':memory:'),chatApis:new ChatApis(()=> 'fixture',mock)});
  try{
    const opponentId=arena.importChatProfiles(['api/openai/gpt-6-sol/medium']).ids[0];
    const match=arena.createHumanMatch({opponentId,game:'tictactoe',side:0});
    autoplay.start(match.id,{apiConsent:true});
    await expect.poll(()=>autoplay.status(match.id)?.phase).toBe('human_turn');
    expect(requests).toHaveLength(0);
    for(const [i,cell] of ['A1','A2','A3'].entries()){
      const decision=arena.match(match.id).humanPlay!.decision!;
      expect(decision.revision).toBe(i*2);
      const result=await app.inject({method:'POST',url:'/api/v1/decisions/'+decision.id+'/human-action',payload:payload(match.id,decision,{type:'place',cell})});
      expect(result.statusCode,result.body).toBe(200);
      if(i<2)await expect.poll(()=>arena.match(match.id).humanPlay?.decision?.revision).toBe(i*2+2);
    }
    await expect.poll(()=>autoplay.status(match.id)?.phase).toBe('completed');
    expect(requests).toHaveLength(2);
    expect(arena.match(match.id).result?.winnerId).toBe(match.humanPlay!.actor);
    expect(arena.rankings()).toEqual([]);
  }finally{await app.close();}
});

test('Desktop autoplay uses one opponent and allows human to continue after pause',async()=>{
  const mock=await fakeDesktop();
  const {arena,app,autoplay}=createServer({store:openStore(':memory:'),desktop:new ArenaDesktop(mock.port)});
  try{
    const {ids}=await autoplay.sync();
    const match=arena.createHumanMatch({opponentId:ids[0],game:'tictactoe',side:0});
    autoplay.start(match.id);
    await expect.poll(()=>autoplay.status(match.id)?.phase).toBe('human_turn');
    expect(mock.turns).toHaveLength(0);
    autoplay.stop(match.id);
    await expect.poll(()=>autoplay.status(match.id)?.phase).toBe('paused');
    expect(arena.match(match.id).status).toBe('PAUSED');
    autoplay.start(match.id);
    await expect.poll(()=>autoplay.status(match.id)?.phase).toBe('human_turn');
    const decision=arena.match(match.id).humanPlay!.decision!;
    expect(arena.submitHuman(decision.id,payload(match.id,decision,{type:'place',cell:'A1'})).accepted).toBe(true);
    await expect.poll(()=>arena.match(match.id).humanPlay?.decision?.revision).toBe(2);
    expect(mock.turns).toHaveLength(1);
  }finally{await app.close();await mock.close();}
});

test('private automatic match hides opponent packet, seed, operator, evaluation and private audit',async()=>{
  const store=openStore(':memory:');
  const {arena,app}=createServer({store});
  try{
    const opponentId=arena.importChatProfiles(['api/openai/gpt-6-sol/medium']).ids[0];
    const match=arena.createHumanMatch({opponentId,game:'battleship',side:0});
    const first=match.humanPlay!.decision!;
    expect(arena.submitHuman(first.id,payload(match.id,first,{type:'place_fleet',ships:fleet})).accepted).toBe(true);
    const sessionId=match.session!.id;
    const projected=(await app.inject('/api/v1/matches/'+match.id+'?view=spectator')).json();
    expect(projected.tournament.seed).toBeUndefined();
    expect(projected.humanPlay.privateState.fleet).toHaveLength(10);
    expect(projected.session.spectatorBoard).toBeUndefined();
    expect((await app.inject('/api/v1/matches/'+match.id+'/current-decision')).json()).toBeNull();
    expect((await app.inject({url:'/api/v1/gamesessions/'+sessionId+'/operator',headers:{'x-arena-judge':'confirmed'}})).statusCode).toBe(403);
    expect((await app.inject({url:'/api/v1/gamesessions/'+sessionId+'/private-audit',headers:{'x-arena-judge':'confirmed'}})).statusCode).toBe(403);
    expect((await app.inject('/api/v1/gamesessions/'+sessionId+'/evaluation?revision=1')).statusCode).toBe(409);
    const modelDecision=arena.currentDecision(match.id)!;
    expect((await app.inject({method:'POST',url:'/api/v1/decisions/'+modelDecision.id+'/submit',payload:{
      expectedRevision:1,clientRequestId:randomUUID(),rawResponse:'DECISION_ID: '+modelDecision.id+'\nACTION: '+JSON.stringify({type:'place_fleet',ships:fleet}),sourceConfirmed:true,chatUsed:'fixture',
    }})).statusCode).toBe(403);
    expect(store.get<{revision:number}>('SELECT revision FROM game_sessions WHERE id=?',sessionId)?.revision).toBe(1);
  }finally{await app.close();}
});


test('automatic duel requires a bound model and keeps manual exchange disabled before start and after pause',async()=>{
  const mock=await fakeDesktop();
  const {arena,app,autoplay}=createServer({store:openStore(':memory:'),desktop:new ArenaDesktop(mock.port)});
  try{
    const manual=arena.saveParticipant({displayName:'Manual',model:'Manual'});
    const bad=await app.inject({method:'POST',url:'/api/v1/matches/human',payload:{opponentId:manual.id,game:'tictactoe',automatic:true}});
    expect(bad.statusCode).toBe(422);
    expect(arena.matchList()).toEqual([]);
    const {ids}=await autoplay.sync();
    const match=arena.createHumanMatch({opponentId:ids[0],game:'tictactoe',side:1,automatic:true});
    expect(match.tournament.humanAutomatic).toBe(true);
    const decision=arena.currentDecision(match.id)!;
    expect((await app.inject('/api/v1/matches/'+match.id+'/current-decision')).json()).toBeNull();
    const forged=await app.inject({method:'POST',url:'/api/v1/decisions/'+decision.id+'/submit',payload:{
      clientRequestId:randomUUID(),expectedRevision:0,rawResponse:'DECISION_ID: '+decision.id+'\nACTION: {"type":"place","cell":"A1"}'}});
    expect(forged.statusCode).toBe(403);
    expect(arena.match(match.id).session?.revision).toBe(0);
    autoplay.start(match.id);
    await expect.poll(()=>arena.match(match.id).humanPlay?.decision?.revision).toBe(1);
    expect(mock.turns).toHaveLength(1);
    expect(mock.turns[0].model_id).toBe(arena.participant(ids[0]).desktopModelId);
    autoplay.stop(match.id);
    await expect.poll(()=>autoplay.status(match.id)?.phase).toBe('paused');
    expect(arena.match(match.id).tournament.humanAutomatic).toBe(true);
    expect(arena.visibleDecision(match.id)).toBeNull();
  }finally{await app.close();await mock.close();}
});
