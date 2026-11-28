import { randomUUID } from 'node:crypto';
import { expect, test } from 'vitest';
import { createServer } from '../../apps/server/src/api.js';
import { openStore } from '../../apps/server/src/db/store.js';
import { ArenaDesktop } from '../../apps/server/src/transport/desktop.js';
import { decisionId, done, event, fakeDesktop, goodAnswer } from '../fixtures/arena-desktop-mock.js';

async function setup(mock: Awaited<ReturnType<typeof fakeDesktop>>, bestOf: 1 | 3 = 1, strict = false, persistent = false,
  deadlines?:{idleMs:number;totalMs:number}) {
  const store = openStore(':memory:');
  const { app, arena, autoplay } = createServer({ store, desktop: new ArenaDesktop(mock.port,fetch,deadlines) });
  const sync = async () => {
    const response = await app.inject({ url: '/api/v1/desktop/catalogue', method: 'POST' });
    expect(response.statusCode, response.body).toBe(200);
    return response.json<{ ids: string[]; total: number; created: number; updated: number }>();
  };
  const info = await sync();
  const tour = arena.startTournament(arena.createTournament({
    title: 'Desktop test', game: 'tictactoe', entrants: info.ids.slice(0, 2), bestOf,
    fairness: { preset: strict ? 'STRICT' : 'SHOWCASE', ...(persistent ? {contextMode:'PERSISTENT_CHAT'} : {}) },
  }).id);
  const matchId = tour.rounds[0].matches[0].id;
  const start = async (options?: {profile?:'fast'|'classic';parallel?:boolean}) => {
    const response = await app.inject({ url: '/api/v1/matches/' + matchId + '/auto/start', method: 'POST', payload:options });
    expect(response.statusCode, response.body).toBe(202);
  };
  return { app, arena, autoplay, store, sync, info, matchId, start, close: async () => { await app.close(); await mock.close(); } };
}

test('imports all 17 exact Direct/Text models idempotently and plays a BO3 with two isolated chats per game', async () => {
  const mock = await fakeDesktop((res, send) => done(res, send, goodAnswer(send) + '\nSAY: This line is for the replay alone.'));
  const ctx = await setup(mock, 3);
  try {
    expect(ctx.info.total).toBe(17);
    expect(ctx.info.created).toBe(17);
    expect(ctx.arena.participants().map(p => p.desktopModelId).sort()).toEqual(mock.models.map(p => p.id).sort());
    expect(ctx.arena.participants().find(p => p.desktopModelId === 'exact/gpt-6-luna-max'))
      .toMatchObject({ model: 'GPT-6 Luna', displayName: 'GPT-6 Luna', desktopEffort: { level: 'max' } });
    expect(ctx.arena.match(ctx.matchId).participants.every(player => player.effort?.level === 'high')).toBe(true);
    expect(await ctx.sync()).toEqual({ ...ctx.info, created: 0, updated: 0 });
    expect(mock.modelQueries[0]).toBe('/api/models?mode=direct&modality=text&force=1');
    await ctx.start();
    await expect.poll(() => ctx.autoplay.status()?.phase, { timeout: 5000 }).toBe('completed');
    const match = ctx.arena.match(ctx.matchId);
    expect(['COMPLETED', 'FORFEITED']).toContain(match.status);
    expect(mock.turns.length).toBeGreaterThanOrEqual(10);
    for (const turn of mock.turns) {
      expect(turn).toMatchObject({ mode: 'direct', modality: 'text', tools: false });
      expect(Object.keys(turn).sort()).toEqual(['chat_id', 'message', 'modality', 'mode', 'model_id', 'tools']);
      expect(decisionId(turn)).toMatch(/^[a-f0-9-]{36}$/);
      const saved=ctx.store.get<{packet:string}>('SELECT packet FROM decisions WHERE id=?',decisionId(turn))!;
      expect(turn.message).toBe(JSON.parse(saved.packet).text);
      expect(turn.model_id).toMatch(/-high$/);
      expect(turn.message).not.toMatch(/OPPONENT_SAY|This line is for the replay alone/);
    }
    const sessionGroups = new Map<string, Map<string, Set<string>>>();
    for (const turn of mock.turns) {
      const session = /^GAME_ID: (.+)$/m.exec(turn.message)![1];
      if (!sessionGroups.has(session)) sessionGroups.set(session, new Map());
      const group = sessionGroups.get(session)!;
      if (!group.has(turn.model_id)) group.set(turn.model_id, new Set());
      group.get(turn.model_id)!.add(turn.chat_id);
    }
    for (const group of sessionGroups.values()) {
      expect(group.size).toBe(2);
      const [first, second] = [...group.values()];
      expect(first.size).toBe(1); expect(second.size).toBe(1);
      expect([...first][0]).not.toBe([...second][0]);
    }
    expect(ctx.arena.replay(match.session!.id).events[0].say).toBe('This line is for the replay alone.');
    expect(ctx.arena.privateAudit(match.session!.id).verifications[0].payload).toMatch(/"transport":"arena_desktop"/);
  } finally { await ctx.close(); }
});

test('challenge freezes the position, opens the existing Desktop window and continues the same reply', async () => {
  let verify = () => {};
  const mock = await fakeDesktop((res, send, index) => {
    if (index !== 0) return done(res, send);
    event(res, { type: 'challenge', kind: 'recaptcha' });
    verify = () => {
      event(res, { type: 'challenge_done' });
      done(res, send);
    };
  });
  const ctx = await setup(mock);
  try {
    await ctx.start();
    await expect.poll(() => ctx.autoplay.status()?.phase).toBe('challenge');
    expect(mock.turns).toHaveLength(1);
    const current = ctx.arena.currentDecision(ctx.matchId)!;
    expect(current.revision).toBe(0);
    expect(current.attempts).toBe(0);
    const duplicate = await ctx.app.inject({ url: '/api/v1/matches/' + ctx.matchId + '/auto/start', method: 'POST' });
    expect(duplicate.statusCode).toBe(409);
    const manual = await ctx.app.inject({ url: '/api/v1/decisions/' + current.id + '/submit', method: 'POST',
      payload: { expectedRevision: current.revision, clientRequestId: randomUUID(), rawResponse: 'invalid' } });
    expect(manual.statusCode).toBe(409);
    const action = await ctx.app.inject({ url: '/api/v1/desktop/show-verification', method: 'POST' });
    expect(action.statusCode).toBe(200);
    expect(mock.showCount()).toBe(1);
    verify();
    await expect.poll(() => ctx.autoplay.status()?.phase).toBe('completed');
    expect(mock.turns).toHaveLength(5);
    expect(ctx.arena.match(ctx.matchId).session?.revision).toBe(5);
  } finally { await ctx.close(); }
});

test('a dropped stream never applies a partial answer, stop and resume preserve the board', async () => {
  const mock = await fakeDesktop((res, send, index) => {
    if (index !== 1) return done(res, send);
    event(res, { type: 'text', model: 'a', text: 'DECISION_ID: ' + decisionId(send) + '\nACTION: {"type":"place","cell":"B1"}' });
    res.end();
  });
  const ctx = await setup(mock);
  try {
    await ctx.start();
    await expect.poll(() => ctx.autoplay.status()?.phase).toBe('paused');
    expect(ctx.arena.match(ctx.matchId).session?.revision).toBe(1);
    expect(ctx.arena.currentDecision(ctx.matchId)?.attempts).toBe(0);
    expect(mock.turns).toHaveLength(2);
    mock.rotateToken();
    await ctx.start();
    await expect.poll(() => ctx.autoplay.status()?.phase).toBe('completed');
    expect(ctx.arena.match(ctx.matchId).session?.revision).toBe(5);
    expect(mock.turns).toHaveLength(6);
  } finally { await ctx.close(); }
});

test('operator can stop an in-flight chat without counting the unplayed move', async () => {
  const mock = await fakeDesktop((res, send, index) => {
    if (index !== 1) return done(res, send);
    event(res, { type: 'ping' });
  });
  const ctx = await setup(mock);
  try {
    await ctx.start();
    await expect.poll(() => mock.turns.length).toBe(2);
    const stop = await ctx.app.inject({ url: '/api/v1/matches/' + ctx.matchId + '/auto/stop', method: 'POST' });
    expect(stop.statusCode).toBe(200);
    await expect.poll(() => ctx.autoplay.status()?.phase).toBe('paused');
    expect(mock.stops).toEqual([{ chat_id: mock.turns[1].chat_id }]);
    expect(ctx.arena.match(ctx.matchId).status).toBe('PAUSED');
    expect(ctx.arena.match(ctx.matchId).session?.revision).toBe(1);
    expect(ctx.arena.currentDecision(ctx.matchId)?.attempts).toBe(0);
  } finally { await ctx.close(); }
});

test('format failures retry the same decision and resolve strict turns without fake operator confirmation', async () => {
  const mock = await fakeDesktop((res, send, index) => done(res, send, index === 0 ? 'No action here' : undefined));
  const ctx = await setup(mock, 1, true);
  try {
    await ctx.start();
    await expect.poll(() => ctx.autoplay.status()?.phase).toBe('completed');
    expect(mock.turns[1].message).toMatch(/^Код ошибки FORMAT_ERROR/);
    expect(decisionId(mock.turns[0])).toBe(decisionId(mock.turns[1]));
    expect(mock.turns[0].chat_id).toBe(mock.turns[1].chat_id);
    expect(mock.turns[2].chat_id).not.toBe(mock.turns[0].chat_id);
    const session = ctx.arena.match(ctx.matchId).session!;
    expect(ctx.arena.privateAudit(session.id).verifications.every(v => !JSON.parse(v.payload).sourceConfirmed)).toBe(true);
  } finally { await ctx.close(); }
});

test('does not send any game prompt when personal workspace memory would be attached', async () => {
  const mock = await fakeDesktop();
  const ctx = await setup(mock);
  try {
    mock.setPrivateMemory();
    await ctx.start();
    await expect.poll(() => ctx.autoplay.status()?.phase).toBe('paused');
    expect(mock.turns).toHaveLength(0);
    expect(ctx.autoplay.status()?.message).toContain('Memory');
    expect(ctx.arena.currentDecision(ctx.matchId)?.attempts).toBe(0);
  } finally { await ctx.close(); }
});

test('a real browser-style SSE subscriber sees challenge and terminal status', async () => {
  let verify = () => {};
  const mock = await fakeDesktop((res, send, index) => {
    if (index !== 0) return done(res, send);
    event(res, { type: 'challenge', kind: 'cloudflare' });
    verify = () => {
      event(res, { type: 'challenge_done' });
      done(res, send);
    };
  });
  const ctx = await setup(mock);
  const signal = AbortSignal.timeout(4500);
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    const url = await ctx.app.listen({ port: 0, host: '127.0.0.1' });
    const stream = await fetch(url + '/api/v1/desktop/events', { signal });
    expect(stream.headers.get('content-type')).toMatch(/text\/event-stream/);
    reader = stream.body!.getReader();
    const decoder = new TextDecoder();
    let content = '';
    const until = async (fragment: string) => {
      while (!content.includes(fragment)) {
        const { value, done } = await reader!.read();
        if (done) throw new Error('The event stream closed before ' + fragment);
        content += decoder.decode(value, { stream: true });
      }
    };
    await until('"run":null');
    await ctx.start();
    await until('"phase":"challenge"');
    expect(content).toContain('"challenge":"cloudflare"');
    expect(content).not.toContain('"chat_id"');
    verify();
    await until('"phase":"completed"');
    expect(ctx.arena.match(ctx.matchId).session?.revision).toBe(5);
  } finally {
    if (reader) void reader.cancel().catch(() => undefined);
    await ctx.close();
  }
});

test('a rate limit or a valid-looking answer for another decision does not charge the player', async () => {
  for (const fault of ['rate_limit', 'other_decision']) {
    const mock = await fakeDesktop((res, send) => {
      if (fault === 'rate_limit') {
        event(res, { type: 'error', code: 'rate_limit' });
        res.end();
      } else done(res, send, 'DECISION_ID: ' + randomUUID() + '\nACTION: {"type":"place","cell":"A1"}');
    });
    const ctx = await setup(mock);
    try {
      await ctx.start();
      await expect.poll(() => ctx.autoplay.status()?.phase).toBe('paused');
      expect(ctx.arena.match(ctx.matchId).session?.revision).toBe(0);
      expect(ctx.arena.currentDecision(ctx.matchId)?.attempts).toBe(0);
      expect(mock.turns).toHaveLength(1);
    } finally { await ctx.close(); }
  }
});

test('account change before the final answer is judged leaves the exact turn open, and resume uses a new chat', async () => {
  let finish = () => {};
  const mock = await fakeDesktop((res, send, index) => {
    if (index === 1) {
      event(res,{type:'text',text:'Unfinished answer'});
      finish = () => done(res,send);
      return;
    }
    done(res,send);
  });
  const ctx = await setup(mock,1,false,true);
  try {
    await ctx.start({profile:'fast'});
    await expect.poll(() => mock.turns.length).toBe(2);
    const pending=ctx.arena.currentDecision(ctx.matchId)!;
    expect(pending.revision).toBe(1);
    mock.setAccount('second-account');
    finish();
    await expect.poll(() => ctx.autoplay.status()?.phase).toBe('paused');
    expect(ctx.autoplay.status()?.message).toMatch(/Аккаунт Arena Desktop изменился/);
    expect(ctx.arena.match(ctx.matchId).events).toHaveLength(1);
    expect(ctx.arena.currentDecision(ctx.matchId)).toMatchObject({id:pending.id,revision:1,attempts:0});
    await ctx.start({profile:'fast'});
    await expect.poll(() => ctx.autoplay.status()?.phase).toBe('completed');
    expect(mock.statusQueries.filter(url => url.endsWith('refresh=1'))).toHaveLength(2);
    expect(mock.turns[2].chat_id).not.toBe(mock.turns[1].chat_id);
    expect(mock.turns[2].model_id).toBe(mock.turns[1].model_id);
    expect(decisionId(mock.turns[2])).toBe(pending.id);
    expect(mock.turns[2].message).toContain('[LEGAL_ACTIONS]');
    expect(mock.turns[2].message).not.toContain('Те же правила');
    expect(mock.turns[3].chat_id).not.toBe(mock.turns[0].chat_id);
    expect(ctx.arena.match(ctx.matchId).session?.revision).toBe(5);
  } finally { await ctx.close(); }
});

test('resume abandons a failed chat even on the same account, without retrying a provider limit on its own', async () => {
  const mock = await fakeDesktop((res, send, index) => {
    if (index !== 2) return done(res,send);
    event(res,{type:'error',code:'rate_limit',message:'That model is rate-limited on Arena right now. example-private-name',wait:75});
    res.end();
  });
  const ctx = await setup(mock,1,false,true);
  try {
    await ctx.start({profile:'fast'});
    await expect.poll(() => ctx.autoplay.status()?.phase).toBe('paused');
    expect(ctx.autoplay.status()?.message).toMatch(/лимит этой модели.*75 с/i);
    expect(ctx.arena.currentDecision(ctx.matchId)).toMatchObject({revision:2,attempts:0});
    expect(mock.turns).toHaveLength(3);
    expect(mock.turns[2].chat_id).toBe(mock.turns[0].chat_id);
    expect(mock.turns[2].message).toContain('Те же правила');
    const diagnostics=await ctx.app.inject({url:'/api/v1/matches/'+ctx.matchId+'/diagnostics'});
    expect(diagnostics.body).not.toContain('example-private-name');
    expect(diagnostics.json().traces.flatMap((trace:{events:unknown[]})=>trace.events)).toContainEqual(
      expect.objectContaining({kind:'stream_error',code:'rate_limit',rateScope:'model',retryAfterSeconds:75}));
    await ctx.start({profile:'fast'});
    await expect.poll(() => ctx.autoplay.status()?.phase).toBe('completed');
    expect(mock.turns[3].chat_id).not.toBe(mock.turns[2].chat_id);
    expect(decisionId(mock.turns[3])).toBe(decisionId(mock.turns[2]));
    expect(mock.turns[3].message).toContain('[LEGAL_ACTIONS]');
    expect(mock.turns[3].message).not.toContain('Те же правила');
    expect(ctx.arena.match(ctx.matchId).events).toHaveLength(5);
  } finally { await ctx.close(); }
});

test('a hidden-information game sends only the current player hand and never the other hand', async () => {
  const mock = await fakeDesktop((res, send) => {
    const actions = JSON.parse(/\[LEGAL_ACTIONS\]\n(.+)\n\[\/LEGAL_ACTIONS\]/.exec(send.message)![1]);
    done(res, send, 'DECISION_ID: ' + decisionId(send) + '\nACTION: ' + JSON.stringify(actions.choices[0]));
  });
  const { app, arena, autoplay } = createServer({ store: openStore(':memory:'), desktop: new ArenaDesktop(mock.port) });
  try {
    const { ids } = await autoplay.sync();
    const tour = arena.startTournament(arena.createTournament({ title: 'Durak privacy', game: 'durak', entrants: ids.slice(0, 2) }).id);
    const id = tour.rounds[0].matches[0].id;
    const { session } = arena.startMatch(id);
    const initial = arena.operator(session!.id).state as unknown as { turn: number; hands: string[][]; deck: string[] };
    autoplay.start(id);
    await expect.poll(() => mock.turns.length).toBeGreaterThanOrEqual(2);
    autoplay.stop(id);
    await expect.poll(() => autoplay.status()?.phase).toBe('paused');
    const packetState = (i: number) => JSON.parse(/\[YOUR_VISIBLE_STATE\]\n(.+)\n\[\/YOUR_VISIBLE_STATE\]/.exec(mock.turns[i].message)![1]);
    expect(packetState(0).privateStateForActor).toEqual({ hand: initial.hands[initial.turn] });
    expect(packetState(1).privateStateForActor).toEqual({ hand: initial.hands[1 - initial.turn] });
    expect(packetState(0).publicState).not.toHaveProperty('hands');
    expect(packetState(0).publicState).not.toHaveProperty('deck');
    expect(mock.turns[0].chat_id).not.toBe(mock.turns[1].chat_id);
  } finally { await app.close(); await mock.close(); }
});

const generationBanner = 'mimo-v2.6-pro\nSomething went wrong with this response, please try again.';
test('a completed Desktop error banner is retried on the same side, chat and decision, without charging a trial', async () => {
  const mock = await fakeDesktop((res, send, index) => done(res, send, index === 1 ? generationBanner : undefined));
  const ctx = await setup(mock);
  try {
    await ctx.start();
    await expect.poll(() => ctx.autoplay.status()?.phase).toBe('retrying');
    expect(ctx.arena.match(ctx.matchId).session?.revision).toBe(1);
    expect(ctx.arena.currentDecision(ctx.matchId)?.attempts).toBe(0);
    await expect.poll(() => ctx.autoplay.status()?.phase, {timeout:4000}).toBe('completed');
    expect(mock.turns[1]).toEqual(mock.turns[2]);
    expect(mock.turns).toHaveLength(6);
    expect(ctx.arena.match(ctx.matchId).session?.revision).toBe(5);
  } finally { await ctx.close(); }
});
test('two explicit generation failures pause the game without a forfeit or another retry', async () => {
  const mock = await fakeDesktop(res => {
    event(res, {type:'error',code:'model',retry:true,message:generationBanner});
    res.end();
  });
  const ctx = await setup(mock);
  try {
    await ctx.start();
    await expect.poll(() => ctx.autoplay.status()?.phase, {timeout:4000}).toBe('paused');
    expect(ctx.autoplay.status()?.message).toContain('дважды');
    expect(ctx.arena.currentDecision(ctx.matchId)?.attempts).toBe(0);
    expect(ctx.arena.match(ctx.matchId).session?.revision).toBe(0);
    expect(mock.turns).toHaveLength(2);
  } finally { await ctx.close(); }
});
test('an operator pasting the error banner never consumes an attempt', async () => {
  const mock = await fakeDesktop();
  const ctx = await setup(mock);
  try {
    ctx.arena.startMatch(ctx.matchId);
    const turn=ctx.arena.currentDecision(ctx.matchId)!;
    const reply=await ctx.app.inject({method:'POST',url:'/api/v1/decisions/'+turn.id+'/submit',
      payload:{clientRequestId:randomUUID(),expectedRevision:0,rawResponse:generationBanner}});
    expect(reply.statusCode).toBe(409);
    expect(reply.json()).toMatchObject({accepted:false,code:'PROVIDER_GENERATION',remaining:turn.maxAttempts});
    expect(ctx.arena.currentDecision(ctx.matchId)).toMatchObject({id:turn.id,attempts:0});
  } finally { await ctx.close(); }
});

test('fast mode sends full to both players first and verified continuations after, telemetry records counts not texts', async()=>{
  const secret='Never publish this reasoning 165938';
  const mock=await fakeDesktop((res,send)=>{
    event(res,{type:'notice',text:"Pacing requests to stay under Arena's rate limits — sending in a few seconds."});
    event(res,{type:'reasoning',model:'a',text:secret});
    event(res,{type:'text',model:'a',text:'partial '+secret});
    event(res,{type:'ping'});
    done(res,send);
  });
  const ctx=await setup(mock);
  try {
    await ctx.start({profile:'fast'});
    await expect.poll(()=>ctx.autoplay.status(ctx.matchId)?.phase).toBe('completed');
    expect(mock.turns).toHaveLength(5);
    expect(mock.turns.slice(0,2).every(t=>!t.message.includes('Те же правила'))).toBe(true);
    expect(mock.turns.slice(2).every(t=>t.message.includes('Те же правила'))).toBe(true);
    expect(mock.turns[0].chat_id).toBe(mock.turns[2].chat_id);
    expect(mock.turns[1].chat_id).toBe(mock.turns[3].chat_id);
    const response=await ctx.app.inject('/api/v1/matches/'+ctx.matchId+'/diagnostics?download=1');
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-disposition']).toMatch(/attachment.*json/);
    expect(response.body).not.toContain(secret);
    expect(response.body).not.toMatch(/A1–C3|test-account|exact\/prompt|LEGAL_ACTIONS|cookie|privateStateForActor/);
    const report=response.json();
    expect(report.traces).toHaveLength(6);
    expect(report.traces[0].events.map((row:{kind:string})=>row.kind)).toEqual(expect.arrayContaining([
      'status_start','chat_check','packet_selected','chat_dispatch','http_headers','desktop_meta','pacing','first_reasoning','first_text','stream_done',
      'judge_start','judge_parse','judge_apply','judge_persist','judge_done','refresh_done',
    ]));
    expect(report.traces[0].events.find((row:{kind:string})=>row.kind==='stream_done').counts).toMatchObject({reasoning:1,text:1,heartbeat:1});
    expect(report.stats.every((row:{profile:string;pacing:number})=>row.profile==='fast'&&row.pacing>0)).toBe(true);
    const session=ctx.arena.match(ctx.matchId).session!;
    expect(ctx.arena.privateAudit(session.id).verifications.at(-1)?.payload).toContain('sentPacketSha256');
  } finally {await ctx.close();}
});

test('fast mode falls back to full when metadata is unavailable, and never compacts stateless turns',async()=>{
  for(const strict of [false,true]) {
    const mock=await fakeDesktop();
    if(!strict) mock.noMetadata();
    const ctx=await setup(mock,1,strict);
    try {
      await ctx.start({profile:'fast'});
      await expect.poll(()=>ctx.autoplay.status(ctx.matchId)?.phase).toBe('completed');
      expect(mock.turns.every(t=>!t.message.includes('Те же правила'))).toBe(true);
      if(strict) expect(new Set(mock.turns.map(t=>t.chat_id)).size).toBe(5);
    } finally {await ctx.close();}
  }
});

test('unannounced remote renewal rejects the short reply and recovers with a full packet only in snapshot mode',async()=>{
  for(const persistent of [false,true]) {
    const mock=await fakeDesktop((res,send,index)=>{
      if(index===2) mock.dropRemoteContext(send.chat_id);
      done(res,send);
    });
    const ctx=await setup(mock,1,false,persistent);
    try {
      await ctx.start({profile:'fast'});
      await expect.poll(()=>ctx.autoplay.status(ctx.matchId)?.phase).toBe(persistent?'paused':'completed');
      expect(mock.turns[2].message).toContain('Те же правила');
      if(persistent) {
        expect(mock.turns).toHaveLength(3);
        expect(ctx.arena.match(ctx.matchId).session?.revision).toBe(2);
        expect(ctx.arena.currentDecision(ctx.matchId)?.attempts).toBe(0);
      } else {
        expect(mock.turns).toHaveLength(6);
        expect(mock.turns[3].message).not.toContain('Те же правила');
        expect(decisionId(mock.turns[2])).toBe(decisionId(mock.turns[3]));
        expect(ctx.arena.match(ctx.matchId).session?.revision).toBe(5);
      }
    } finally {await ctx.close();}
  }
});

test('parallel games use independent chats, reject a third and stopping one never stops the other',async()=>{
  const pending: (()=>void)[]=[];
  const mock=await fakeDesktop((res,send,index)=>{
    if(index<2) pending[index]=()=>done(res,send);
    else done(res,send);
  });
  const ctx=await setup(mock);
  try {
    const make=()=>ctx.arena.startTournament(ctx.arena.createTournament({title:'Another',game:'tictactoe',entrants:ctx.info.ids.slice(0,2)}).id).rounds[0].matches[0].id;
    const second=make(), third=make();
    const start=(id:string,parallel:boolean)=>ctx.app.inject({method:'POST',url:'/api/v1/matches/'+id+'/auto/start',payload:{parallel}});
    await ctx.start();
    await expect.poll(()=>pending.length).toBe(1);
    expect((await start(second,false)).statusCode).toBe(409);
    expect((await start(second,true)).statusCode).toBe(202);
    await expect.poll(()=>pending.length).toBe(2);
    expect((await start(third,true)).statusCode).toBe(409);
    expect((await start(second,true)).statusCode).toBe(409);
    expect((await ctx.app.inject('/api/v1/desktop')).json().runs.map((r:{matchId:string})=>r.matchId).sort())
      .toEqual([ctx.matchId,second].sort());
    expect(mock.turns[0].chat_id).not.toBe(mock.turns[1].chat_id);
    expect((await ctx.app.inject({method:'POST',url:'/api/v1/matches/'+ctx.matchId+'/auto/stop'})).statusCode).toBe(200);
    await expect.poll(()=>ctx.autoplay.status(ctx.matchId)?.phase).toBe('paused');
    expect(ctx.autoplay.status(second)?.phase).toBe('thinking');
    expect(mock.stops).toEqual([{chat_id:mock.turns[0].chat_id}]);
    pending[1]();
    await expect.poll(()=>ctx.autoplay.status(second)?.phase).toBe('completed');
    expect(ctx.arena.match(second).session?.revision).toBe(5);
    expect(ctx.arena.match(ctx.matchId).session?.revision).toBe(0);
  } finally {await ctx.close();}
});

test('one rate limit leaves an in-flight game alone but pauses before new network work',async()=>{
  const pending:(()=>void)[]=[];
  const mock=await fakeDesktop((res,send,index)=>{
    pending[index]=()=>{
      if(index===0) {event(res,{type:'error',code:'rate_limit'});res.end();}
      else done(res,send);
    };
  });
  const ctx=await setup(mock);
  try {
    const second=ctx.arena.startTournament(ctx.arena.createTournament({title:'Other',game:'tictactoe',entrants:ctx.info.ids.slice(0,2)}).id).rounds[0].matches[0].id;
    await ctx.start();
    await expect.poll(()=>pending.length).toBe(1);
    const started=await ctx.app.inject({method:'POST',url:'/api/v1/matches/'+second+'/auto/start',payload:{parallel:true}});
    expect(started.statusCode).toBe(202);
    await expect.poll(()=>pending.length).toBe(2);
    pending[0]();
    await expect.poll(()=>ctx.autoplay.status(ctx.matchId)?.phase).toBe('paused');
    expect(ctx.autoplay.status(second)?.phase).toBe('thinking');
    pending[1]();
    await expect.poll(()=>ctx.autoplay.status(second)?.phase).toBe('paused');
    expect(ctx.autoplay.status(second)?.message).toContain('Этот ход не отправлялся');
    const diagnostics=await ctx.app.inject({url:'/api/v1/matches/'+second+'/diagnostics'});
    expect(diagnostics.body).toContain('DESKTOP_SHARED_PAUSE');
    expect(ctx.arena.match(second).session?.revision).toBe(1);
    expect(mock.turns).toHaveLength(2);
    expect(mock.stops).toHaveLength(0);
  } finally {await ctx.close();}
});

test('a model-scoped limit does not stop a parallel match with different models',async()=>{
  let rejectFirst=()=>{}, finishSecond=()=>{};
  const mock=await fakeDesktop((res,send,index)=>{
    if(index===0) {rejectFirst=()=>{
      event(res,{type:'error',code:'rate_limit',message:'That model is rate-limited on Arena right now.',wait:60});res.end();
    };return;}
    if(index===1) {finishSecond=()=>done(res,send);return;}
    done(res,send);
  });
  const ctx=await setup(mock);
  try {
    const second=ctx.arena.startTournament(ctx.arena.createTournament({
      title:'Unrelated models',game:'tictactoe',entrants:ctx.info.ids.slice(2,4)
    }).id).rounds[0].matches[0].id;
    await ctx.start();
    await expect.poll(()=>mock.turns.length).toBe(1);
    ctx.autoplay.start(second,{parallel:true});
    await expect.poll(()=>mock.turns.length).toBe(2);
    rejectFirst();
    await expect.poll(()=>ctx.autoplay.status(ctx.matchId)?.phase).toBe('paused');
    finishSecond();
    await expect.poll(()=>ctx.autoplay.status(second)?.phase).toBe('completed');
    expect(ctx.arena.match(second).session?.revision).toBe(5);
    expect(mock.turns).toHaveLength(6);
  } finally {await ctx.close();}
});

test('Desktop internal retries and a final generation error do not trigger an additional outer request',async()=>{
  const mock=await fakeDesktop(res=>{
    event(res,{type:'auto_retry',attempt:1,max:2});
    event(res,{type:'error',code:'model',retry:true});
    res.end();
  });
  const ctx=await setup(mock);
  try {
    await ctx.start();
    await expect.poll(()=>ctx.autoplay.status(ctx.matchId)?.phase).toBe('paused');
    expect(ctx.autoplay.status(ctx.matchId)?.message).toContain('Дополнительный повтор не отправлен');
    expect(mock.turns).toHaveLength(1);
    expect(ctx.arena.currentDecision(ctx.matchId)?.attempts).toBe(0);
  } finally {await ctx.close();}
});

test('idle SSE with a good-looking partial move pauses without a write and resumes the same decision in a new chat',async()=>{
  const mock=await fakeDesktop((res,send,index)=>{
    if(index!==0) return done(res,send);
    event(res,{type:'text',text:goodAnswer(send)});
    const heartbeat=setInterval(()=>event(res,{type:'ping'}),30);
    res.on('close',()=>clearInterval(heartbeat));
  });
  const ctx=await setup(mock,1,false,false,{idleMs:200,totalMs:3000});
  try {
    await ctx.start();
    await expect.poll(()=>ctx.autoplay.status(ctx.matchId)?.phase).toBe('paused');
    expect(ctx.arena.match(ctx.matchId).session?.revision).toBe(0);
    expect(ctx.arena.currentDecision(ctx.matchId)).toMatchObject({id:decisionId(mock.turns[0]),revision:0,attempts:0});
    expect(mock.stops).toHaveLength(1);
    const diagnostics=await ctx.app.inject({url:'/api/v1/matches/'+ctx.matchId+'/diagnostics'});
    expect(diagnostics.body).toContain('DESKTOP_IDLE_TIMEOUT');
    await ctx.start();
    await expect.poll(()=>ctx.autoplay.status(ctx.matchId)?.phase).toBe('completed');
    expect(mock.turns[1].chat_id).not.toBe(mock.turns[0].chat_id);
    expect(mock.turns[1].message).toBe(mock.turns[0].message);
  } finally {await ctx.close();}
});
