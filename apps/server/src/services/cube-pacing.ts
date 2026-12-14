import {setTimeout as wait} from 'node:timers/promises';
import {DesktopError} from '../transport/desktop.js';

export type CubeRateScope='daily'|'model'|'modality'|'account'|'unknown';
export type CubeRate={scope:CubeRateScope;seconds?:number};
export function cubeRate(error:unknown):CubeRate|undefined{
 if(error instanceof DesktopError&&error.code==='DESKTOP_RATE_LIMIT')return {scope:error.rate?.rateScope??'unknown',seconds:error.rate?.retryAfterSeconds};
 return undefined;
}
// Race-local dispatch gate. One in-flight request per contestant, FIFO among
// eligible requests. Global cooldown protects the shared Desktop account.
export class CubePacing{
 private active=0;
 private queue:{desktop:boolean;id:string}[]=[];
 private nextDesktop=0;
 private globalUntil=0;
 private modelUntil=new Map<string,number>();
 private blockedGlobal=false;
 private blockedModels=new Set<string>();
 constructor(private readonly parallel:number,private readonly spacing:number){}
 blocked(id:string,desktop:boolean){return desktop&&(this.blockedGlobal||this.blockedModels.has(id))}
 private readyAt(id:string,desktop:boolean){return desktop?Math.max(this.nextDesktop,this.globalUntil,this.modelUntil.get(id)??0):0}
 rate(id:string,rate:CubeRate,retries:number){
  // Never retry daily limits, never shorten Retry-After, and cap retry count.
  const seconds=Math.max(5,rate.seconds??10*2**Math.min(retries,2)),global=rate.scope!=='model';
  const until=Date.now()+seconds*1000;
  if(global)this.globalUntil=Math.max(this.globalUntil,until);
  else this.modelUntil.set(id,Math.max(this.modelUntil.get(id)??0,until));
  const retry=rate.scope!=='daily'&&seconds<=30&&retries<2;
  if(!retry){if(global)this.blockedGlobal=true;else this.blockedModels.add(id)}
  return {retry,until};
 }
 async acquire(id:string,desktop:boolean,signal:AbortSignal,report:(until:number|undefined)=>void){
  const ticket={desktop,id};this.queue.push(ticket);
  let previous:number|undefined;
  try{
   for(;;){
    signal.throwIfAborted();
    if(this.blocked(id,desktop))throw new DesktopError('DESKTOP_RATE_LIMIT','Лимит не снят; автоматический повтор остановлен.');
    const now=Date.now(),ready=this.readyAt(id,desktop);
    const first=this.queue.find(t=>!this.blocked(t.id,t.desktop)&&this.readyAt(t.id,t.desktop)<=now);
    if(this.active<this.parallel&&first===ticket){
     this.active++;if(desktop)this.nextDesktop=now+this.spacing;
     let released=false;return ()=>{if(!released){released=true;this.active--}};
    }
    const cooldown=desktop?Math.max(this.globalUntil,this.modelUntil.get(id)??0):0;
    const until=cooldown>now?cooldown:undefined;
    if(previous!==until){previous=until;report(until)}
    await wait(Math.max(20,Math.min(100,ready>now?ready-now:50)),undefined,{signal});
   }
  }finally{this.queue=this.queue.filter(t=>t!==ticket)}
 }
}
