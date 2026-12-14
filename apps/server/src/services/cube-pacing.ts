import {setTimeout as wait} from 'node:timers/promises';
import {DesktopError} from '../transport/desktop.js';

export type CubeRateScope='daily'|'model'|'modality'|'account'|'unknown';
export type CubeRate={scope:CubeRateScope;seconds?:number};
export type Cooldown={until:number;scope:CubeRateScope;observedAt:number;accountKey?:string};
// This is a local admission denial, not a new HTTP/SSE rate-limit response.
export class CubeCooldownError extends DesktopError{
 constructor(readonly cooldown:Cooldown|undefined){
  super('DESKTOP_RATE_LIMIT','Сохранённый лимит Arena Desktop ещё действует. Запрос не отправлен.',undefined,{rateScope:cooldown?.scope??'unknown'});
 }
}
export function activeCubeCooldown(state:CubeCooldowns,id:string,now=Date.now()):Cooldown|undefined{
 return [state.account,state.global,state.models.get(id)].filter((c):c is Cooldown=>!!c&&c.until>now).sort((a,b)=>b.until-a.until)[0];
}
export function cubeRate(error:unknown):CubeRate|undefined{
 if(error instanceof DesktopError&&error.code==='DESKTOP_RATE_LIMIT')return {scope:error.rate?.rateScope??'unknown',seconds:error.rate?.retryAfterSeconds};
 return undefined;
}
export type CubeCooldowns={nextDesktop:number;account?:Cooldown;global?:Cooldown;models:Map<string,Cooldown>};
export const createCubeCooldowns=():CubeCooldowns=>({nextDesktop:0,models:new Map()});
export function rememberCubeCooldown(state:CubeCooldowns,id:string,scope:CubeRateScope,until:number,observedAt=Date.now(),accountKey?:string):Cooldown{
 const next:Cooldown={until,scope,observedAt,accountKey};
 if(!Number.isSafeInteger(until)||until<=Date.now())return next;
 const previous=scope==='model'?state.models.get(id):scope==='account'?state.account:state.global;
 // A newer observation never shortens a still-live provider deadline.
 if(previous&&previous.until>Date.now()){
  next.until=Math.max(next.until,previous.until);
  next.observedAt=Math.max(next.observedAt,previous.observedAt);
  // Preserve a non-account scope and never reclassify it as an account block.
  if(scope!=='model'&&scope!=='account'&&previous.until>until)next.scope=previous.scope;
  if(scope==='account'&&previous.accountKey!==accountKey)next.accountKey=undefined;
 }
 if(scope==='model')state.models.set(id,next);
 else if(scope==='account')state.account=next;
 else state.global=next;
 return next;
}
export function cubeRateScope(value:unknown):CubeRateScope{
 return value==='daily'||value==='model'||value==='modality'||value==='account'?value:'unknown';
}
// Race-local dispatch gate with process-wide provider cooldowns. One in-flight
// request per contestant, FIFO among eligible requests. No account switching.
export class CubePacing{
 private active=0;
 private queue:{desktop:boolean;id:string}[]=[];
 private blockedGlobal=false;
 private blockedModels=new Set<string>();
 private globalWindows=0;
 constructor(private readonly parallel:number,private readonly spacing:number,private readonly cooldowns=createCubeCooldowns()){}
 private cooldown(id:string){
  return activeCubeCooldown(this.cooldowns,id);
 }
 blocked(id:string,desktop:boolean){return desktop&&(this.blockedGlobal||this.blockedModels.has(id)||(this.cooldown(id)?.until??0)>Date.now()+30000)}
 private readyAt(id:string,desktop:boolean){return desktop?Math.max(this.cooldowns.nextDesktop,this.cooldown(id)?.until??0):0}
 defer(id:string,scope:CubeRateScope,ms:number){
  const until=Date.now()+ms;
  rememberCubeCooldown(this.cooldowns,id,scope,until);
  return Math.max(until,this.cooldown(id)?.until??0);
 }
 rate(id:string,rate:CubeRate,retries:number,accountKey?:string){
  const global=rate.scope!=='model',now=Date.now();
  // Never shorten Retry-After. For an unknown daily reset do not probe again
  // automatically; retain a conservative one-minute process cooldown.
  const seconds=Math.max(5,rate.seconds??(rate.scope==='daily'?60:10*2**Math.min(retries,2)));
  const until=now+seconds*1000;
  if(global&&Math.max(this.cooldowns.global?.until??0,this.cooldowns.account?.until??0)<=now)this.globalWindows++;
  const saved=rememberCubeCooldown(this.cooldowns,id,rate.scope,until,now,accountKey);
  const retry=rate.scope!=='daily'&&seconds<=30&&retries<2&&(!global||this.globalWindows<=2)&&!this.blockedGlobal&&!this.blockedModels.has(id);
  if(!retry){if(global)this.blockedGlobal=true;else this.blockedModels.add(id)}
  return {retry,until:saved.until,observedAt:saved.observedAt,accountKey:saved.accountKey};
 }
 async acquire(id:string,desktop:boolean,signal:AbortSignal,report:(until:number|undefined)=>void){
  const ticket={desktop,id};this.queue.push(ticket);
  let previous:number|undefined;
  try{
   for(;;){
    signal.throwIfAborted();
    if(this.blocked(id,desktop)){
     throw new CubeCooldownError(this.cooldown(id));
    }
    const now=Date.now(),ready=this.readyAt(id,desktop);
    const first=this.queue.find(t=>!this.blocked(t.id,t.desktop)&&this.readyAt(t.id,t.desktop)<=now);
    if(this.active<this.parallel&&first===ticket){
     this.active++;if(desktop)this.cooldowns.nextDesktop=now+this.spacing;
     let released=false;return ()=>{if(!released){released=true;this.active--}};
    }
    const cooldown=desktop?this.cooldown(id)?.until??0:0;
    const until=cooldown>now?cooldown:undefined;
    if(previous!==until){previous=until;report(until)}
    await wait(Math.max(20,Math.min(100,ready>now?ready-now:50)),undefined,{signal});
   }
  }finally{this.queue=this.queue.filter(t=>t!==ticket)}
 }
}
