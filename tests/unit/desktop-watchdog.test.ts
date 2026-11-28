import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ArenaDesktop } from '../../apps/server/src/transport/desktop.js';
import type { TraceInput } from '../../packages/shared/src/desktop-trace.js';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function playScript(blocks: {ms:number;data:object;end?:true}[], controller=new AbortController(), deadlines?:{idleMs:number;totalMs:number}) {
  const chatId='test-watchdog', encode=new TextEncoder(), trace:TraceInput[]=[];
  let cancelled=false;
  const request:typeof fetch=async input=>{
    const {pathname}=new URL(String(input));
    if(pathname==='/') return new Response('<title>Arena Desktop</title><meta name="api-token" content="'+ 'x'.repeat(43)+'">',{headers:{'content-type':'text/html'}});
    if(pathname==='/api/memory') return Response.json({enabled:false});
    if(pathname!=='/api/chat') throw new Error('Unexpected '+pathname);
    const timers:ReturnType<typeof setTimeout>[]=[];
    const event=(out:ReadableStreamDefaultController,data:object)=>out.enqueue(encode.encode('data: '+JSON.stringify(data)+'\n\n'));
    return new Response(new ReadableStream({
      start(out) {
        event(out,{type:'meta',mode:'direct',modality:'text',dual:false,chat_id:chatId});
        for(const block of blocks) timers.push(setTimeout(()=>{
          event(out,block.data);
          if(block.end) out.close();
        },block.ms));
      },
      cancel(){cancelled=true;timers.forEach(clearTimeout);},
    }),{headers:{'content-type':'text/event-stream'}});
  };
  const run=new ArenaDesktop(19651,request,deadlines).play({chatId,modelId:'model',prompt:'test',signal:controller.signal,
    onChallenge(){},onTrace:e=>trace.push(e)});
  return {run, trace, cancelled:()=>cancelled};
}
const blocks=(kind:string,times:number[])=>times.map(ms=>({ms,data:{type:kind,text:'new fragment'}}));
const final={type:'done',chat_id:'test-watchdog',dual:false,text_a:'Завершённый ход'};

test('progress keeps a 14 minute Desktop response alive past the old 550 second limit',async()=>{
  const {run,trace}=playScript([...blocks('reasoning',[20,120,220,320,420,520,620,720].map(s=>s*1000)),
    {ms:840_000,data:final,end:true}]);
  await vi.advanceTimersByTimeAsync(841_000);
  await expect(run).resolves.toBe(final.text_a);
  expect(trace.some(row=>row.kind==='desktop_deadline')).toBe(false);
});

test('heartbeats do not postpone the idle deadline and the stream is cancelled',async()=>{
  const {run,trace,cancelled}=playScript(blocks('ping',[100,200,300,400,500,590,650,700].map(s=>s*1000)));
  const rejection=expect(run).rejects.toMatchObject({code:'DESKTOP_IDLE_TIMEOUT'});
  await vi.advanceTimersByTimeAsync(601_000);
  await rejection;
  expect(cancelled()).toBe(true);
  expect(trace).toContainEqual(expect.objectContaining({kind:'desktop_deadline',code:'DESKTOP_IDLE_TIMEOUT'}));
});

test('continuous progress cannot keep a request past the total deadline',async()=>{
  const {run,trace,cancelled}=playScript(blocks('text',[10,20,30,40,50,60,70,80,90,95]),undefined,{idleMs:22,totalMs:85});
  const rejection=expect(run).rejects.toMatchObject({code:'DESKTOP_TOTAL_TIMEOUT'});
  await vi.advanceTimersByTimeAsync(87);
  await rejection;
  expect(cancelled()).toBe(true);
  expect(trace).toContainEqual(expect.objectContaining({kind:'desktop_deadline',code:'DESKTOP_TOTAL_TIMEOUT'}));
});

test('operator stop cancels an active stream without reporting a deadline',async()=>{
  const controller=new AbortController();
  const {run,trace,cancelled}=playScript(blocks('reasoning',[18,35,50]),controller,{idleMs:22,totalMs:200});
  const rejection=expect(run).rejects.toMatchObject({name:'AbortError'});
  await vi.advanceTimersByTimeAsync(20);
  controller.abort();
  await rejection;
  expect(cancelled()).toBe(true);
  expect(trace.some(row=>row.kind==='desktop_deadline')).toBe(false);
});
