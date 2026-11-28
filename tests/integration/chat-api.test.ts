import { randomUUID } from 'node:crypto';
import { expect,test } from 'vitest';
import { createServer } from '../../apps/server/src/api.js';
import { openStore } from '../../apps/server/src/db/store.js';
import { ChatApis, chatRequest, readChatApi } from '../../apps/server/src/transport/chat-api.js';
import { ArenaDesktop } from '../../apps/server/src/transport/desktop.js';
import { chatProfile,chatProfiles } from '../../packages/shared/src/chat-profiles.js';
import { event,fakeDesktop } from '../fixtures/arena-desktop-mock.js';

const profiles={openai:'api/openai/gpt-6-sol/medium',zai:'api/zai/glm-5.3-flash/max',
  deepseek:'api/deepseek/deepseek-flash/instant',deepseekThinking:'api/deepseek/deepseek-flash/thinking',
  web:'web/openai/gpt-6-sol/instant'};
type Body=ReturnType<typeof chatRequest>;
function stream(data:object[], done=true) {
  return new Response(data.map(row=>'data: '+JSON.stringify(row)+'\r\n\r\n').join('')+(done?'data: [DONE]\r\n\r\n':''),
    {headers:{'Content-Type':'text/event-stream'}});
}
function answer(model:string,text:string) {
  return stream([{model,choices:[{index:0,delta:{reasoning_content:'fixture reasoning'}}]},
    {model,choices:[{index:0,delta:{content:text}}]},
    {model,choices:[{index:0,delta:{},finish_reason:'stop'}]}]);
}
function fixtureText(body:Body) {
  const prompt=body.messages.at(-1)!.content;
  const decision=/^DECISION_ID: ([a-f0-9-]+)$/m.exec(prompt)?.[1];
  const turn=Number(/^TURN: (\d+)$/m.exec(prompt)?.[1]);
  return 'DECISION_ID: '+decision+'\nACTION: '+JSON.stringify({type:'place',cell:['A1','B1','A2','B2','A3'][turn-1]});
}
function createMatch(arena:ReturnType<typeof createServer>['arena'],entrants:string[],fairness?:object) {
  return arena.startTournament(arena.createTournament({title:'Transport fixture',game:'tictactoe',entrants,fairness}).id).rounds[0].matches[0].id;
}

const requestedVariants = [
  ['openai','gpt-5.6-sol','instant','none'],['openai','gpt-5.6-sol','medium','medium'],['openai','gpt-5.6-sol','high','high'],
  ['openai','gpt-6-sol','instant','none'],['openai','gpt-6-sol','medium','medium'],['openai','gpt-6-sol','high','high'],
  ['zai','glm-5.2','high','high'],['zai','glm-5.2','max','max'],
  ['zai','glm-5.3','low','low'],['zai','glm-5.3','high','high'],['zai','glm-5.3','max','max'],
  ['zai','glm-5.3-flash','low','low'],['zai','glm-5.3-flash','high','high'],['zai','glm-5.3-flash','max','max'],
] as const;

test.each(requestedVariants)('official autoplay sends %s %s at %s (%s) and scores the move',async(provider,model,level,effort)=>{
  const calls:{url:string;body:Body}[]=[];
  const mock:typeof fetch=async(url,init)=>{
    const body=JSON.parse(String(init?.body)) as Body;
    calls.push({url:String(url),body});
    return answer(body.model,fixtureText(body));
  };
  const {app,arena,autoplay}=createServer({store:openStore(':memory:'),chatApis:new ChatApis(()=> 'fixture',mock)});
  try {
    const profile='api/'+provider+'/'+model+'/'+level;
    const match=createMatch(arena,arena.importChatProfiles([profile,profiles.deepseek]).ids);
    expect(arena.match(match).participants.find(p=>p.chatProfileId===profile)?.effort?.level).toBe(level);
    autoplay.start(match,{apiConsent:true});
    await expect.poll(()=>autoplay.status(match)?.phase).toBe('completed');
    expect(arena.match(match).session?.revision).toBe(5);
    const targeted=calls.filter(row=>row.body.model===model);
    expect(targeted.length).toBeGreaterThanOrEqual(2);
    for(const {url,body} of targeted) {
      expect(url).toBe(provider==='openai'?'https://api.openai.com/v1/chat/completions':'https://api.z.ai/api/paas/v4/chat/completions');
      expect(body.reasoning_effort).toBe(effort);
      expect(body).not.toHaveProperty('tools');
      if(provider==='zai') expect(body).toHaveProperty('thinking.type','enabled');
      else expect(body).toHaveProperty('store',false);
    }
  } finally {await app.close();}
});

test('all 14 requested API profiles import as a batch without keys or outgoing calls',async()=>{
  let requests=0;
  const {app,arena}=createServer({store:openStore(':memory:'),chatApis:new ChatApis(()=>undefined,async()=>{
    requests++;
    throw Error('unexpected call');
  })});
  try {
    const listing=(await app.inject('/api/v1/chat-profiles')).json();
    const ids=listing.profiles.filter((p:{channel:string;provider:string})=>p.channel==='api'&&(p.provider==='openai'||p.provider==='zai'))
      .map((p:{id:string})=>p.id);
    expect(ids.sort()).toEqual(requestedVariants.map(([p,m,l])=>'api/'+p+'/'+m+'/'+l).sort());
    const upload=await app.inject({method:'POST',url:'/api/v1/participants/chat-profiles',payload:{ids}});
    expect(upload.json()).toMatchObject({created:14,total:14});
    expect(arena.participants()).toHaveLength(14);
    expect(requests).toBe(0);
  } finally {await app.close();}
});

test('bridge keys are not sent and unavailable models never fall back',async()=>{
  const profile=chatProfile(profiles.openai)!;
  let key='sk-bridge-fixture',calls=0;
  const api=new ChatApis(()=>key,async()=>{
    calls++;
    return Response.json({error:'vendor body is not shown'},{status:404});
  });
  const send=()=>api.play(profile,'fixture',[],new AbortController().signal,()=>{});
  expect(api.configured()).toEqual([]);
  await expect(send()).rejects.toMatchObject({code:'API_KEY'});
  expect(calls).toBe(0);
  key='fixture';
  await expect(send()).rejects.toMatchObject({code:'API_MODEL_UNAVAILABLE'});
  expect(calls).toBe(1);
});

test('imports exactly 16 web variants and 16 API variants without account access and locks effort at registration',async()=>{
  const {app,arena}=createServer({store:openStore(':memory:'),chatApis:new ChatApis(()=>undefined)});
  try {
    const listing=(await app.inject('/api/v1/chat-profiles')).json();
    const web=chatProfiles.filter(p=>p.channel==='web'),api=chatProfiles.filter(p=>p.channel==='api');
    expect([web.length,api.length]).toEqual([16,16]);
    expect(listing.configuredApi).toEqual([]);
    const ids=[...web,...api].map(p=>p.id);
    const post=()=>app.inject({method:'POST',url:'/api/v1/participants/chat-profiles',payload:{ids}});
    const first=(await post()).json();
    expect(first.created).toBe(32);
    const again=(await post()).json();
    expect(again.created).toBe(0);
    expect(again.ids).toEqual(first.ids);
    const a=first.ids[ids.indexOf(profiles.web)],b=first.ids[ids.indexOf(profiles.deepseekThinking)];
    expect(()=>arena.saveParticipant({chatProfileId:profiles.openai},a)).toThrow();
    const t=arena.createTournament({title:'Locked',game:'tictactoe',entrants:[a,b],efforts:{[a]:{level:'max'},[b]:{level:'low'}}});
    expect(t.players.find(p=>p.id===a)?.effort?.level).toBe('instant');
    expect(t.players.find(p=>p.id===b)?.effort?.level).toBe('thinking');
    expect(t.players.find(p=>p.id===a)?.chatUrl).toBe('https://chatgpt.com/');
    arena.startTournament(t.id);
    const m=arena.startMatch(arena.tournament(t.id).rounds[0].matches[0].id);
    if(m.participants.find(p=>p.id===a)?.entrantId!==arena.currentDecision(m.id)?.actor) {
      const d=arena.currentDecision(m.id)!;
      expect(arena.submit(d.id,{clientRequestId:randomUUID(),expectedRevision:0,sourceConfirmed:true,chatUsed:'Fixture API',
        rawResponse:'DECISION_ID: '+d.id+'\nACTION: {"type":"place","cell":"A1"}'}).accepted).toBe(true);
    }
    const d=arena.currentDecision(m.id)!;
    expect(d.sourceRequired).toBe(true);
    const outcome=arena.submit(d.id,{clientRequestId:randomUUID(),expectedRevision:d.revision,
      rawResponse:'DECISION_ID: '+d.id+'\nACTION: {"type":"place","cell":"B1"}'});
    expect(outcome).toMatchObject({accepted:false,code:'SOURCE_CONFIRMATION_REQUIRED'});
  } finally {await app.close();}
});

test('official API auto game sends fixed efforts, uses isolated histories and keeps auth out of telemetry',async()=>{
  const calls:{url:string;body:Body}[]=[];
  const mocked:typeof fetch=async(url,init)=>{
    const body=JSON.parse(String(init?.body)) as Body;
    calls.push({url:String(url),body});
    expect(init?.redirect).toBe('error');
    expect((init?.headers as Record<string,string>).Authorization).toBe('Bearer TEST-SECRET-CREDENTIAL');
    expect(body).not.toHaveProperty('tools');
    expect(body).not.toHaveProperty('tool_choice');
    return answer(body.model,fixtureText(body));
  };
  const {app,arena,autoplay}=createServer({store:openStore(':memory:'),chatApis:new ChatApis(()=> 'TEST-SECRET-CREDENTIAL',mocked)});
  try {
    const entrants=arena.importChatProfiles([profiles.openai,profiles.zai]).ids;
    const match=createMatch(arena,entrants);
    const path='/api/v1/matches/'+match+'/auto/start';
    expect((await app.inject({method:'POST',url:path,payload:{profile:'fast'}})).statusCode).toBe(422);
    expect(calls).toHaveLength(0);
    expect((await app.inject({method:'POST',url:path,payload:{profile:'fast',apiConsent:true}})).statusCode).toBe(202);
    await expect.poll(()=>autoplay.status(match)?.phase).toBe('completed');
    expect(calls).toHaveLength(5);
    for(const call of calls) {
      const isOpenAI=call.body.model==='gpt-6-sol';
      expect(call.url).toBe(isOpenAI?'https://api.openai.com/v1/chat/completions':'https://api.z.ai/api/paas/v4/chat/completions');
      expect(call.body.reasoning_effort).toBe(isOpenAI?'medium':'max');
      expect(call.body.messages.map(m=>m.role)).toEqual(Array.from({length:call.body.messages.length},(_,i)=>i%2?'assistant':'user'));
      if(isOpenAI) expect(call.body).toHaveProperty('store',false);
      else expect(call.body).toHaveProperty('thinking.type','enabled');
    }
    const matchData=arena.match(match);
    expect(matchData.session?.revision).toBe(5);
    expect(calls.slice(0,2).every(c=>c.body.messages.length===1)).toBe(true);
    expect(calls[2].body.messages).toHaveLength(3);
    expect(calls[2].body.messages[0].content).toBe(calls[0].body.messages[0].content);
    expect(calls[2].body.messages[0].content).not.toBe(calls[1].body.messages[0].content);
    expect(calls[2].body.messages.at(-1)?.content).toContain('Те же правила');
    const report=await app.inject('/api/v1/matches/'+match+'/diagnostics?download=1');
    expect(report.body).not.toMatch(/TEST-SECRET-CREDENTIAL|fixture reasoning|LEGAL_ACTIONS/);
    expect(report.json().traces.some((row:{transport:string})=>row.transport==='official_chat_api')).toBe(true);
    expect(arena.privateAudit(matchData.session!.id).verifications.some(row=>row.payload.includes('official_chat_api'))).toBe(true);
  } finally {await app.close();}
});

test('DeepSeek-V4.1-Flash can meet another variant of the same model over Desktop, and Thinking/Instant are explicit',async()=>{
  const mock=await fakeDesktop();
  const calls:Body[]=[];
  const mocked:typeof fetch=async(url,init)=>{
    expect(String(url)).toBe('https://api.deepseek.com/chat/completions');
    const body=JSON.parse(String(init?.body)) as Body;
    calls.push(body);
    expect(body.model).toBe('deepseek-flash');
    expect(body).toHaveProperty('thinking.type','disabled');
    expect(body.reasoning_effort).toBe('none');
    return answer('DeepSeek-V4.1-Flash-1017',fixtureText(body));
  };
  const {app,arena,autoplay}=createServer({store:openStore(':memory:'),desktop:new ArenaDesktop(mock.port),chatApis:new ChatApis(()=> 'fixture',mocked)});
  try {
    const thinker=chatRequest(chatProfile(profiles.deepseekThinking)!,'test',[]);
    expect(thinker).toMatchObject({model:'deepseek-flash',thinking:{type:'enabled'},reasoning_effort:'high'});
    const desktop=arena.importDesktopModels(mock.models.filter(p=>p.name==='deepseek-v4.1-flash-high')).ids[0];
    const [api]=arena.importChatProfiles([profiles.deepseek]).ids;
    const match=createMatch(arena,[desktop,api]);
    expect(arena.match(match).participants.map(p=>p.model)).toEqual(['DeepSeek-V4.1-Flash','DeepSeek-V4.1-Flash']);
    const out=await app.inject({method:'POST',url:'/api/v1/matches/'+match+'/auto/start',payload:{apiConsent:true}});
    expect(out.statusCode).toBe(202);
    await expect.poll(()=>autoplay.status(match)?.phase).toBe('completed');
    expect(mock.turns.length).toBeGreaterThan(0);
    expect(calls.length+mock.turns.length).toBe(5);
    expect(mock.turns.every(t=>t.model_id==='exact/deepseek-v4.1-flash-high')).toBe(true);
    expect(arena.rankings().map(r=>r.platform).sort()).toEqual(['Arena Desktop','DeepSeek API']);
  } finally {await app.close();await mock.close();}
});

test('rejects wrong model, length and incomplete API streams without accepting partial ACTION',async()=>{
  const profile=chatProfile(profiles.openai)!;
  await expect(readChatApi(answer('gpt-5.6-sol','untrusted'),profile)).rejects.toMatchObject({code:'API_MODEL'});
  await expect(readChatApi(stream([{model:profile.apiModel,choices:[{delta:{content:'partial'},finish_reason:'length'}]}]),profile))
    .rejects.toMatchObject({code:'API_INCOMPLETE'});
  await expect(readChatApi(stream([{model:profile.apiModel,choices:[{delta:{content:'partial'},finish_reason:'stop'}]}],false),profile))
    .rejects.toMatchObject({code:'API_PROTOCOL'});
});

test('a Desktop account quota does not pause a parallel API-only match',async()=>{
  let rejectDesktop=()=>{}, finishFirstApi=()=>{};
  const mock=await fakeDesktop(res=>{rejectDesktop=()=>{
    event(res,{type:'error',code:'rate_limit',message:'Arena is rate-limiting this account.',wait:60});res.end();
  };});
  let calls=0;
  const api:typeof fetch=async(_url,init)=>{
    const body=JSON.parse(String(init?.body)) as Body;
    const response=answer(body.model,fixtureText(body));
    if(++calls===1) return new Promise<Response>(resolve=>{finishFirstApi=()=>resolve(response);});
    return response;
  };
  const {app,arena,autoplay}=createServer({store:openStore(':memory:'),desktop:new ArenaDesktop(mock.port),chatApis:new ChatApis(()=> 'fixture',api)});
  try {
    const desktop=createMatch(arena,arena.importDesktopModels(mock.models).ids.slice(0,2));
    const official=createMatch(arena,arena.importChatProfiles([profiles.openai,profiles.zai]).ids);
    autoplay.start(desktop);
    await expect.poll(()=>mock.turns.length).toBe(1);
    autoplay.start(official,{parallel:true,apiConsent:true});
    await expect.poll(()=>calls).toBe(1);
    rejectDesktop();
    await expect.poll(()=>autoplay.status(desktop)?.phase).toBe('paused');
    finishFirstApi();
    await expect.poll(()=>autoplay.status(official)?.phase).toBe('completed');
    expect(calls).toBe(5);
  } finally { finishFirstApi();await app.close();await mock.close(); }
});

test('missing API key never opens a network request and remote throttling does not consume a game attempt',async()=>{
  let requests=0,key:string|undefined;
  const mocked:typeof fetch=async()=>{
    requests++;
    return new Response('must not fetch this error body',{status:429});
  };
  const {app,arena,autoplay}=createServer({store:openStore(':memory:'),chatApis:new ChatApis(()=>key,mocked)});
  try {
    const match=createMatch(arena,arena.importChatProfiles([profiles.openai,profiles.zai]).ids);
    const start=()=>app.inject({method:'POST',url:'/api/v1/matches/'+match+'/auto/start',payload:{apiConsent:true}});
    expect((await start()).json()).toMatchObject({code:'API_KEY'});
    expect(requests).toBe(0);
    key='fixture';
    expect((await start()).statusCode).toBe(202);
    await expect.poll(()=>autoplay.status(match)?.phase).toBe('paused');
    expect(requests).toBe(1);
    expect(arena.match(match).session?.revision).toBe(0);
    expect(arena.currentDecision(match)?.attempts).toBe(0);
  } finally {await app.close();}
});
