import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createInterface } from 'node:readline';
import { existsSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import type { AnalysisInput, Evaluation } from '../../../../packages/shared/src/evaluation.js';
import { split } from './math.js';

export const stockfishLimits = { threads: 1, hashMiB: 8, nodes: 60000, timeMs: 550 };
const fenPattern = /^[prnbqkPRNBQK1-8/]+ [wb] (?:[KQkq]+|-) (?:[a-h][36]|-) [0-9]+ [0-9]+$/;
const movePattern = /^[a-h][1-8][a-h][1-8][qrbn]?$/;
export function stockfishCommand(input:AnalysisInput) {
  const fen=String(input.board.fen??'');
  if(!fenPattern.test(fen)) return;
  const h=input.chessHistory;
  return h && h.moves.length<=400 && fenPattern.test(h.start) && h.moves.every(m=>movePattern.test(m))
    ? 'position fen '+h.start+(h.moves.length?' moves '+h.moves.join(' '):'') : 'position fen '+fen;
}

export function parseStockfish(lines: readonly string[], blackToMove: boolean, engine = 'Stockfish'): Evaluation | undefined {
  let best:Evaluation|undefined;
  for(const line of lines) {
    if(!line.startsWith('info ') || /\b(?:lowerbound|upperbound)\b/.test(line)) continue;
    const depth=Number(/\bdepth (\d+)/.exec(line)?.[1]??0);
    if(!depth || (best?.depth??0)>depth) continue;
    const score=/\bscore (cp|mate) (-?\d+)/.exec(line);
    if(!score) continue;
    const value=Number(score[2]);
    const white=value*(blackToMove?-1:1);
    const wdl=/\bwdl (\d+) (\d+) (\d+)/.exec(line)?.slice(1).map(Number);
    // An older UCI build without WDL must not masquerade as native probability calibration.
    if(!wdl || wdl.length!==3 || wdl.reduce((s,n)=>s+n,0)!==1000) continue;
    const winsResult=split(blackToMove?[wdl[2],wdl[1],wdl[0]]:[wdl[0],wdl[1],wdl[2]]);
    best={method:'stockfish',engine,depth,nodes:Number(/\bnodes (\d+)/.exec(line)?.[1]??0),...winsResult,
      ...(score[1]==='mate' ? {mate:{seat:white>0?0:1,moves:Math.abs(white)}} : {centipawns:white})};
  }
  return best;
}
export function stockfishPath() {
  const env=process.env.AI_ARENA_STOCKFISH?.trim();
  if(env==='off') return null;
  if(env) return resolve(env);
  const local=resolve('engines',process.platform==='win32'?'stockfish.exe':'stockfish');
  if(existsSync(local)) return local;
  if (process.platform==='win32') return null;
  return existsSync('/usr/games/stockfish')?'/usr/games/stockfish':'stockfish';
}

type Waiter = { stop: (error?: Error) => void; accept: (line:string)=>void };
export class Stockfish {
  private child?:ChildProcessWithoutNullStreams;
  private waiter?:Waiter;
  private disabledUntil=0;
  private idle?:ReturnType<typeof setTimeout>;
  private engine='Stockfish';
  constructor(private readonly binary=stockfishPath()) {}
  close() {
    clearTimeout(this.idle);
    const proc=this.child;
    this.child=undefined;
    this.waiter?.stop(new Error('engine closed'));
    proc?.kill();
  }
  private read(commands:string[], end:RegExp, ms:number, collect=false):Promise<string[]> {
    const child=this.child;
    if(!child) return Promise.reject(new Error('engine not running'));
    return new Promise((success,fail)=>{
      const lines:string[]=[];
      const timer=setTimeout(()=>stop(new Error('engine deadline')),ms);
      const stop=(error?:Error)=>{
        clearTimeout(timer);
        this.waiter=undefined;
        if(error) fail(error); else success(lines);
      };
      this.waiter={stop,accept:line=>{
        if(collect && line.length<2048){if(lines.length>=256&&end.test(line))lines.shift();if(lines.length<256)lines.push(line);}
        if(end.test(line)) stop();
      }};
      child.stdin.write(commands.join('\n')+'\n', error=>{ if(error && this.waiter?.stop===stop) stop(error); });
    });
  }
  private async open() {
    if(this.child) return;
    if(!this.binary) throw new Error('engine unavailable');
    const proc=spawn(this.binary,[],{windowsHide:true,stdio:'pipe',...(isAbsolute(this.binary)?{cwd:dirname(this.binary)}:{})});
    this.child=proc;
    const fail=()=>{
      if(this.child!==proc) return;
      this.child=undefined;
      this.waiter?.stop(new Error('engine exited'));
      proc.kill();
    };
    proc.on('error',fail);
    proc.stdin.on('error',fail);
    proc.on('close',fail);
    proc.stderr.resume();
    const messages=createInterface({input:proc.stdout});
    messages.on('line',line=>{if(this.child===proc) this.waiter?.accept(line);});
    const init=await this.read(['uci'],/^uciok$/,1600,true);
    const name=init.find(line=>line.startsWith('id name Stockfish'));
    if(!name || !init.some(line=>line.startsWith('option name UCI_ShowWDL '))) throw new Error('unsupported engine');
    this.engine=name.slice(8,80).trim();
    await this.read(['setoption name UCI_ShowWDL value true','setoption name MultiPV value 1',
      'setoption name Threads value '+stockfishLimits.threads,'setoption name Hash value '+stockfishLimits.hashMiB,
      'isready'],/^readyok$/,1600);
  }
  async choose(input:AnalysisInput,skill:number,ms:number,signal:AbortSignal){
    const command=stockfishCommand(input);
    if(!command||!this.binary)throw new Error('Stockfish unavailable');
    signal.throwIfAborted();const abort=()=>this.close();signal.addEventListener('abort',abort,{once:true});
    try{
      await this.open();signal.throwIfAborted();
      await this.read(['ucinewgame','setoption name UCI_LimitStrength value false','setoption name Skill Level value '+Math.max(0,Math.min(20,Math.trunc(skill))),'isready'],/^readyok$/,1600);
      const lines=await this.read([command,'go movetime '+Math.max(1,Math.trunc(ms))],/^bestmove\\s/,ms+2000,true);
      signal.throwIfAborted();const best=lines.findLast(line=>line.startsWith('bestmove '))?.split(' ')[1];
      if(!best||!movePattern.test(best))throw new Error('Invalid bestmove');return best;
    }finally{signal.removeEventListener('abort',abort);this.close();}
  }
  async analyze(input:AnalysisInput) {
    const command=stockfishCommand(input);
    if(!this.binary || !command || Date.now()<this.disabledUntil) return;
    clearTimeout(this.idle);
    try{
      await this.open();
      const lines=await this.read(['ucinewgame','isready'],/^readyok$/,400).then(()=>
        this.read([command,'go nodes '+stockfishLimits.nodes+' movetime '+stockfishLimits.timeMs],/^bestmove\s/,850,true));
      this.idle=setTimeout(()=>this.close(),45000);
      this.idle.unref();
      return parseStockfish(lines,String(input.board.fen).split(' ')[1]==='b',this.engine);
    }catch{
      this.close();
      this.disabledUntil=Date.now()+60000;
      return undefined;
    }
  }
}
