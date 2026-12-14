import {Worker} from 'node:worker_threads';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
import {randomUUID} from 'node:crypto';
import {games} from '../../../../packages/core/src/registry.js';
import type {GameState} from '../../../../packages/core/src/game.js';
import {Stockfish} from '../analysis/stockfish.js';
import {mistakeChoice} from '../analysis/engine-search.js';
import {Arena,ArenaError} from './arena.js';
function workerForDraughts(){
  if(!import.meta.url.endsWith('.ts'))return new Worker(new URL('../analysis/engine-worker.js',import.meta.url),{execArgv:[]});
  const loader=pathToFileURL(createRequire(import.meta.url).resolve('tsx/esm/api')).href;
  const source=new URL('../analysis/engine-worker.ts',import.meta.url).href;
  return new Worker(new URL('data:text/javascript,'+encodeURIComponent('import { tsImport } from '+JSON.stringify(loader)+'; await tsImport('+JSON.stringify(source)+', import.meta.url);')),{execArgv:[]});
}
export async function runEngineTurn(arena:Arena,matchId:string,signal:AbortSignal){
  const turn=arena.engineTurn(matchId),{profile,state,decisionId,revision,actor}=turn;
  signal.throwIfAborted();let action:unknown;
  const legal=games[profile.game].getLegalActions(state,actor).choices??[];
  if(profile.game==='chess'){
    // The agreed-draw decision is not a UCI board move. Never send it to Stockfish.
    action=legal.find(a=>(a as {type:string}).type==='decline_draw')??mistakeChoice(state,profile,decisionId);
    if(!action){
      const chess=state as GameState&{initialFen:string;moves:{from:string;to:string;promotion?:string}[]};
      const clock=turn.clock;
      const ms=Math.min(profile.ms,Math.max(1,clock?clock.remainingMs[clock.activeSeat]+(clock.delayRemainingMs??0)-100:profile.ms));
      try{
        const uci=await new Stockfish().choose({game:'chess',seats:state.players,result:state.result,board:games.chess.getPublicState(state),chessHistory:{start:chess.initialFen,moves:chess.moves.map(m=>m.from+m.to+(m.promotion??''))}},profile.skill,ms,signal);
        action=legal.find(a=>{const m=a as {type:string;from?:string;to?:string;promotion?:string};return m.type==='move'&&(m.from??'')+(m.to??'')+(m.promotion??'')===uci;});
      }catch{signal.throwIfAborted();throw new ArenaError(503,'ENGINE_STOCKFISH','Stockfish недоступен. Установите его через scripts/windows-stockfish.ps1 или задайте AI_ARENA_STOCKFISH.');}
    }
  }else{
    action=await new Promise<unknown>((resolve,reject)=>{
      const worker=workerForDraughts();let settled=false;
      const finish=(error?:unknown,result?:unknown)=>{if(settled)return;settled=true;clearTimeout(timer);signal.removeEventListener('abort',abort);void worker.terminate();if(error)reject(error);else resolve(result);};
      const abort=()=>finish(signal.reason??new Error('Stopped'));
      const timer=setTimeout(()=>finish(new ArenaError(503,'ENGINE_TIMEOUT','Шашечный движок не ответил в срок.')),profile.ms+5000);
      signal.addEventListener('abort',abort,{once:true});if(signal.aborted){abort();return;}
      worker.once('message',(data:{action?:unknown;error?:boolean})=>data.error?finish(new Error('Engine failed')):finish(undefined,data.action));
      worker.once('error',finish);worker.once('exit',()=>finish(new Error('Engine exited')));
      worker.postMessage({state,profile,seed:decisionId});
    });
  }
  signal.throwIfAborted();
  if(!action||!legal.some(a=>JSON.stringify(a)===JSON.stringify(action)))throw new ArenaError(503,'ENGINE_ILLEGAL','Движок не вернул допустимый ход. Позиция сохранена.');
  const result=arena.submit(decisionId,{clientRequestId:randomUUID(),expectedRevision:revision,matchId,actor,rawResponse:'DECISION_ID: '+decisionId+'\nACTION: '+JSON.stringify(action)},{engineId:profile.id});
  if(!result.accepted)throw new ArenaError(409,result.code,'Ход движка не принят судьёй.');
  return result;
}
