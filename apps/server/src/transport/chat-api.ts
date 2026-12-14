import type { ChatProfile, ChatProvider } from '../../../../packages/shared/src/chat-profiles.js';
import type { TraceInput } from '../../../../packages/shared/src/desktop-trace.js';
import { DesktopError } from './desktop.js';

const endpoints = {
  openai: { url:'https://api.openai.com/v1/chat/completions', env:'AI_ARENA_OPENAI_API_KEY' },
  zai: { url:'https://api.z.ai/api/paas/v4/chat/completions', env:'AI_ARENA_ZAI_API_KEY' },
  deepseek: { url:'https://api.deepseek.com/chat/completions', env:'AI_ARENA_DEEPSEEK_API_KEY' },
} as const;
const maxBytes = 8*1024*1024;
const maxReply = 128*1024;
const bad = (code:string,message:string) => new DesktopError('API_'+code,message);
const invalid = () => bad('PROTOCOL','Поток API не содержит подтверждённого полного ответа. Ход и попытки сохранены.');
const object = (v:unknown):Record<string,unknown> => v!==null&&typeof v==='object'&&!Array.isArray(v)?v as Record<string,unknown>:{};
function sameModel(profile:ChatProfile,value:unknown) {
  if(typeof value!=='string' || !profile.apiModel) return false;
  const actual=value.toLowerCase();
  if(actual===profile.apiModel) return true;
  if(profile.provider==='deepseek') return /^deepseek-v4\.1-flash(?:-\d{4})?$/.test(actual);
  return profile.provider==='openai' && actual.startsWith(profile.apiModel+'-') && /^\d{4}-\d\d-\d\d$/.test(actual.slice(profile.apiModel.length+1));
}
type Message = {role:'user'|'assistant';content:string};
type Exchange = {prompt:string;answer:string};
type Trace = (event:TraceInput)=>void;
export function chatRequest(profile:ChatProfile,prompt:string,history:readonly Exchange[]) {
  if(profile.channel!=='api'||!profile.apiModel||!profile.apiEffort) throw bad('BINDING','Этот профиль не поддерживает авторизованный API.');
  let bytes=Buffer.byteLength(prompt);
  const messages:Message[]=[];
  for(const turn of history) {
    bytes+=Buffer.byteLength(turn.prompt)+Buffer.byteLength(turn.answer);
    if(bytes>maxBytes) throw bad('CONTEXT_SIZE','История API слишком большая. Арена не сокращает её без подтверждения.');
    messages.push({role:'user',content:turn.prompt},{role:'assistant',content:turn.answer});
  }
  messages.push({role:'user',content:prompt});
  return {model:profile.apiModel,reasoning_effort:profile.apiEffort,messages,stream:true,
    ...(profile.provider==='openai'?{store:false}:{thinking:{type:profile.apiEffort==='none'?'disabled':'enabled'}})};
}
export async function readChatApi(response:Response,profile:ChatProfile,trace:Trace=()=>{}) {
  if(!/^text\/event-stream\b/i.test(response.headers.get('content-type')??'')||!response.body) throw invalid();
  const reader=response.body.getReader();
  const decoder=new TextDecoder('utf-8',{fatal:true});
  const counts={reasoning:0,text:0,chars:0,heartbeat:0,longestGapMs:0,visibleChars:0};
  let buffer='', answer='', seenModel=false, finished=false, complete=false, bytes=0, answerBytes=0;
  let lastChunk=performance.now(), lastText:number|undefined, lastProgress=lastChunk;
  function block(event:string) {
    const raw=event.split(/\r?\n/).filter(line=>line.startsWith('data:')).map(line=>line.slice(5).trimStart()).join('\n');
    if(!raw) return;
    if(raw.trim()==='[DONE]') {complete=true;return;}
    let packet:Record<string,unknown>;
    try {packet=object(JSON.parse(raw));} catch {throw invalid();}
    if(packet.error) throw bad('PROVIDER','Провайдер сообщил об ошибке генерации. Ход не списан.');
    if(packet.model!==undefined) {
      if(!sameModel(profile,packet.model)) throw bad('MODEL','Провайдер вернул другую модель. Ход не принят.');
      seenModel=true;
    }
    if(!Array.isArray(packet.choices)||packet.choices.length===0) return;
    if(packet.choices.length!==1) throw invalid();
    const choice=object(packet.choices[0]);
    const delta=object(choice.delta);
    if((choice.index!==undefined&&choice.index!==0) || delta.tool_calls || delta.function_call || delta.refusal) {
      throw bad('OUTPUT','API вернул не текстовый ход. Дополнительные режимы и инструменты не используются.');
    }
    const reasoning=delta.reasoning_content??delta.reasoning;
    if(typeof reasoning==='string'&&reasoning.length) {
      if(!counts.reasoning) trace({kind:'first_reasoning'});
      counts.reasoning++; counts.chars+=reasoning.length;
    }
    if(typeof delta.content==='string'&&delta.content.length) {
      if(finished) throw invalid();
      if(!counts.text) trace({kind:'first_text'});
      counts.text++; counts.visibleChars+=delta.content.length;
      lastText=performance.now();
      answer+=delta.content;
      answerBytes+=Buffer.byteLength(delta.content);
      if(answerBytes>maxReply) throw bad('OUTPUT_SIZE','Ответ API превысил предел игрового транспорта. Ход не принят.');
    }
    if(choice.finish_reason!=null) {
      if(choice.finish_reason!=='stop') throw bad('INCOMPLETE','API не завершил обычный текстовый ответ. Ход не принят.');
      finished=true;
    }
  }
  try {
    while(!complete) {
      const next=await reader.read();
      const now=performance.now();
      counts.longestGapMs=Math.max(counts.longestGapMs,Math.round(now-lastChunk)); lastChunk=now;
      if(next.done) {
        buffer+=decoder.decode();
        if(buffer.trim()) block(buffer);
        break;
      }
      bytes+=next.value.byteLength;
      if(bytes>maxBytes) throw bad('STREAM_SIZE','Поток API превысил размер, с которым работает игровой транспорт.');
      buffer+=decoder.decode(next.value,{stream:true});
      for(let boundary=/\r?\n\r?\n/.exec(buffer);boundary&&!complete;boundary=/\r?\n\r?\n/.exec(buffer)) {
        block(buffer.slice(0,boundary.index)); buffer=buffer.slice(boundary.index+boundary[0].length);
      }
      if(now-lastProgress>=10000&&!complete) {trace({kind:'stream_progress',bytes,counts:{...counts}});lastProgress=now;}
    }
    if(!complete||!finished||!seenModel||!answer.trim()) {
      trace({kind:'stream_end',code:'NO_VERIFIED_DONE',bytes,counts:{...counts}});
      throw invalid();
    }
    trace({kind:'stream_done',bytes:Buffer.byteLength(answer),counts:{...counts,
      sinceLastTextMs:lastText===undefined?undefined:Math.round(performance.now()-lastText)}});
    return answer;
  } finally {void reader.cancel().catch(()=>undefined);reader.releaseLock();}
}

export class ChatApis {
  constructor(private readonly getKey:(provider:ChatProvider)=>string|undefined=provider=>process.env[endpoints[provider].env]?.trim(),
    private readonly request:typeof fetch=fetch) {}
  configured() {return (Object.keys(endpoints) as ChatProvider[]).filter(p=>{
    const key=this.getKey(p);
    return !!key && !/^sk-bridge-/i.test(key);
  });}
  verify(profile:ChatProfile) {
    const key=this.getKey(profile.provider);
    if(!key) throw bad('KEY','Не настроен отдельный ключ '+endpoints[profile.provider].env+'.');
    if(/^sk-bridge-/i.test(key)) throw bad('KEY','Для официального API нужен ключ разработчика. Ключ Cookie Bridge не подходит.');
    return key;
  }
  async play(profile:ChatProfile,prompt:string,history:readonly Exchange[],signal:AbortSignal,trace:Trace,maxWaitMs=550000) {
    const key=this.verify(profile);
    const body=JSON.stringify(chatRequest(profile,prompt,history));
    if(Buffer.byteLength(body)>maxBytes) throw bad('CONTEXT_SIZE','История API превышает предел отправки. Арена не обрезает её автоматически.');
    const deadline=AbortSignal.timeout(Math.min(610000,Math.max(1000,maxWaitMs)));
    try {
      trace({kind:'chat_dispatch',bytes:Buffer.byteLength(body)});
      const response=await this.request(endpoints[profile.provider].url,{
        method:'POST', redirect:'error',cache:'no-store',signal:AbortSignal.any([signal,deadline]),
        headers:{Authorization:'Bearer '+key,'Content-Type':'application/json',Accept:'text/event-stream'},body,
      });
      trace({kind:'http_headers',status:response.status});
      if(!response.ok) {
        void response.body?.cancel().catch(()=>undefined);
        const status=response.status;
        throw (status===429?bad('RATE_LIMIT','Провайдер API ограничил запросы. Матч на паузе без повтора и без штрафа.')
          : status===401||status===403?bad('AUTH','Ключ API отклонён или не имеет доступа к этой модели.')
          : status===402?bad('BILLING','Проверьте баланс и доступ на стороне API.')
          : status===404?bad('MODEL_UNAVAILABLE','API не нашёл выбранную модель или она недоступна вашему ключу. Арена не меняет модель автоматически.')
          : status===400||status===422?bad('REQUEST','Провайдер не принял параметры (HTTP '+status+'). Проверьте доступность модели и Effort для этого ключа. Запрос не повторён.')
          : bad('HTTP','Провайдер отклонил запрос API (HTTP '+status+'). Модель и Effort не изменены.'));
      }
      return await readChatApi(response,profile,trace);
    } catch(error) {
      signal.throwIfAborted();
      if(deadline.aborted) throw bad('TIMEOUT','API не завершил ход за техническое окно. Частичный ответ не принят.');
      if(error instanceof DesktopError) throw error;
      throw bad('CONNECTION','Соединение с API прервалось. Ход не принят. Автоматического повтора запроса нет.');
    }
  }
}
