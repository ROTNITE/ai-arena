import { Worker } from 'node:worker_threads';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import type { AnalysisInput, Evaluation } from '../../../../packages/shared/src/evaluation.js';
import { finalResult } from './math.js';
import { Stockfish } from './stockfish.js';

function workerForAnalysis() {
  if(!import.meta.url.endsWith('.ts')) return new Worker(new URL('./worker.js',import.meta.url),{execArgv:[]});
  // Standalone TS worker in dev and Vitest, compiled JS in the distribution.
  const require=createRequire(import.meta.url);
  const loader=pathToFileURL(require.resolve('tsx/esm/api')).href;
  const source=new URL('./worker.ts',import.meta.url).href;
  const bootstrap='import { tsImport } from '+JSON.stringify(loader)+'; await tsImport('+JSON.stringify(source)+', import.meta.url);';
  return new Worker(new URL('data:text/javascript,'+encodeURIComponent(bootstrap)),{execArgv:[]});
}
function positionKey(input:AnalysisInput) {
  const { game, board } = input;
  const position={...board};
  for(const key of ['last','lastMove','checkedKing','drawOffer','lastHand']) delete position[key];
  return createHash('sha256').update(JSON.stringify([game,position,input.chessHistory,input.draughtsHistory,input.durakRound])).digest('hex');
}
export class EvaluationController {
  private worker?:Worker;
  private queue:Promise<unknown>=Promise.resolve();
  private pending=new Map<string,Promise<Evaluation|null>>();
  private cache=new Map<string,Evaluation>();
  private closed=false;
  constructor(private readonly stockfish=new Stockfish()) {}
  async close() {
    this.closed=true;
    this.stockfish.close();
    await this.worker?.terminate();
  }
  async get(input:AnalysisInput):Promise<Evaluation|null> {
    if(this.closed) return null;
    const result=finalResult(input);
    if(result) return result;
    const key=positionKey(input);
    const cached=this.cache.get(key);
    if(cached) {
      this.cache.delete(key);
      this.cache.set(key,cached);
      return cached;
    }
    const existing=this.pending.get(key);
    if(existing) return existing;
    if(this.pending.size>=4) return null;
    const promise=this.queue.then(async ()=>{
      if(this.closed) return null;
      return (input.game==='chess' ? await this.stockfish.analyze(input) : undefined) ?? (this.closed?null:await this.compute(input));
    }).then(evaluation=>{
      if(evaluation) {
        this.cache.set(key,evaluation);
        if(this.cache.size>192) this.cache.delete(this.cache.keys().next().value!);
      }
      return evaluation;
    }).catch(()=>null).finally(()=>this.pending.delete(key));
    this.pending.set(key,promise);
    this.queue=promise;
    return promise;
  }
  private compute(input:AnalysisInput):Promise<Evaluation|null> {
    const worker=this.worker??=workerForAnalysis();
    worker.ref();
    return new Promise(resolve=>{
      const onMessage=(value:Evaluation|null)=>settle(value);
      const onError=()=>settle(null,true);
      const timer=setTimeout(onError,1200);
      const settle=(result:Evaluation|null, broken=false)=>{
        clearTimeout(timer);
        worker.removeListener('message',onMessage);
        worker.removeListener('error',onError);
        worker.removeListener('exit',onError);
        if(broken) {
          if(this.worker===worker) this.worker=undefined;
          void worker.terminate().catch(()=>undefined);
        } else worker.unref();
        resolve(result);
      };
      worker.once('message',onMessage);
      worker.once('error',onError);
      worker.once('exit',onError);
      try{worker.postMessage(input);}catch{onError();}
    });
  }
}
