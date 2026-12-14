import {z} from 'zod';
import {Cube,scramble,type Cubie,type Face} from './cubic-engine.js';
import {random} from './random.js';
export const cubeRulesVersion='cubic-race-v1';
export const cubeFastRulesVersion='cubic-race-v2';
export const cubeSoloRulesVersion='cubic-solo-v1';
export const maxCubeParticipants=8;
export const cubeDifficulties=[
 {label:'Новичок',turns:2},{label:'Ученик',turns:4},{label:'Любитель',turns:6},{label:'Продвинутый',turns:8},
 {label:'Опытный',turns:12},{label:'Эксперт',turns:16},{label:'Мастер',turns:22},{label:'Экстремальный',turns:30},
] as const;
export const cubeModes={speedsolve:'Speedsolve — скорость',step:'Step-by-step — короткие серии',fewest:'Fewest Moves — минимум ходов',solo:'Одиночная сборка — без лимитов'} as const;
export const cubeSettingsSchema=z.strictObject({
 difficulty:z.number().int().min(1).max(8).default(2),
 mode:z.enum(['speedsolve','step','fewest','solo']).default('step'),
 requestSeconds:z.number().int().min(5).max(120).default(25),
 parallel:z.number().int().min(1).max(8).default(2),
 pacingMs:z.number().int().min(500).max(6000).default(3000),
});
export type CubeSettings=z.infer<typeof cubeSettingsSchema>;
export const cubeBatchLimit=(mode:CubeSettings['mode'])=>mode==='step'?5:mode==='fewest'||mode==='solo'?80:30;
export const cubeConfigSchema=z.strictObject({
 title:z.string().trim().min(1).max(120),
 participantIds:z.array(z.string().uuid()).min(1).max(maxCubeParticipants).refine(v=>new Set(v).size===v.length,'Участники должны быть уникальны'),
 format:z.enum(['single','ao5']).default('ao5'),
 limitSeconds:z.number().int().min(15).max(600).nullable().default(180),
 seed:z.string().trim().min(1).max(128).optional(),
 settings:cubeSettingsSchema.optional(),
}).superRefine((c,ctx)=>{
 const solo=c.settings?.mode==='solo';
 if(solo?c.participantIds.length!==1:c.participantIds.length<2)ctx.addIssue({code:'custom',path:['participantIds'],message:solo?'Одиночная сборка требует одну модель':'Для гонки нужны минимум две модели'});
 if((solo||c.settings?.mode==='fewest')&&c.format!=='single')ctx.addIssue({code:'custom',path:['format'],message:'Этот режим использует одну сборку'});
 if(!solo&&c.limitSeconds===null)ctx.addIssue({code:'custom',path:['limitSeconds'],message:'Для гонки требуется лимит времени'});
}).transform(c=>({...c,limitSeconds:c.settings?.mode==='solo'?null:c.limitSeconds}));
export type CubeConfig=z.infer<typeof cubeConfigSchema>;
export const cubeMoveSchema=z.string().regex(/^[RLUDFB](?:'|2)?$/);
export const cubeActionSchema=z.strictObject({moves:z.array(cubeMoveSchema).min(1).max(80)});
export const cubeMaxMoves=400;
export const cubeMaxRequests=24;
export function cubeScramble(seed:string,round:number,difficulty=7):string[]{
 const level=cubeDifficulties[difficulty-1];if(!level)throw new Error('Invalid cube difficulty');
 for(let attempt=0;attempt<100;attempt++){
  const next=random(JSON.stringify(difficulty===7?[cubeRulesVersion,seed,round,attempt]:[cubeFastRulesVersion,seed,round,difficulty,attempt]));
  const moves=scramble(level.turns,()=>next()/2**32);
  if(!cubeFromMoves(moves).solved())return moves;
 }
 throw new Error('Failed to scramble cube');
}
export function cubeFromMoves(moves:readonly string[]):Cube{const cube=new Cube();for(const m of moves)cube.apply(m);return cube}
export function cubeFromBoard(board:Cubie[]):Cube{const cube=new Cube();cube.cubies=structuredClone(board);return cube}
export function cubeFacelets(cube:Cube):Record<Face,string>{const n=cube.net();return {U:n.U.join(''),R:n.R.join(''),F:n.F.join(''),D:n.D.join(''),L:n.L.join(''),B:n.B.join('')}}
export function cubePrompt(cube:Cube,id:string,remainingMs:number,remainingMoves:number,invalid=false):string{
 return ['AI Arena — independent 3×3×3 Rubik cube speedsolve. Solve this cube by face turns only. No external tools. The judge applies your exact moves and checks all 54 stickers.',
 'Notation: U=up, R=right, F=front, D=down, L=left, B=back. Each move is clockwise as viewed directly from outside that face; apostrophe is counterclockwise; 2 is 180 degrees. Facelets below are row-major as viewed from outside each face; U top row borders B; D top row borders F; side top rows border U. Letters denote the original center face/color. Centers are fixed. Face orientation and colors are not interchangeable.',
 'FACELETS: '+JSON.stringify(cubeFacelets(cube)),
 'REMAINING_MS: '+Math.max(0,Math.floor(remainingMs)), 'REMAINING_MOVES: '+remainingMoves,
 invalid?'Your last response was invalid. Follow the exact output format.':'Return a complete solution if possible, or a useful sequence towards the solution. You will receive the resulting state.',
 'Return ONLY these two lines, with 1–80 valid moves. No code fences, explanation or claimed time.',
 'DECISION_ID: '+id,
 'ACTION: {"moves":["R","U\'","F2"]}'].join('\n');
}
export function parseCubeReply(raw:string,id:string):string[]|null{
 if(raw.length>32768)return null;
 const lines=raw.trim().split(/\r?\n/);
 if(lines.length!==2||lines[0]!=='DECISION_ID: '+id||!lines[1].startsWith('ACTION: '))return null;
 try{const parsed=cubeActionSchema.safeParse(JSON.parse(lines[1].slice(8)));return parsed.success?parsed.data.moves:null}catch{return null}
}
// No concrete example moves: copying the old example produced valid but useless batches.
export function cubeFastPrompt(cube:Cube,id:string,remainingMs:number,remainingMoves:number,requestMs:number,mode:CubeSettings['mode'],previous:string[],feedback?:string,short=false){
 const limit=Math.min(remainingMoves,cubeBatchLimit(mode),short?3:80);
 const target=Math.max(1,Math.min(8,Math.floor(requestMs/3000)));
 return [
  'Competitive 3x3 cube. Act NOW. No tools, explanations or hidden long search. Do not wait to find a full solution: return your best legal batch before the deadline.',
  'OBJECTIVE: '+(mode==='fewest'?'Solve in the fewest total face turns; every applied turn counts.':mode==='step'?'Make useful short progress; plan several consecutive turns together.':'Solve as quickly as possible; return the full solution if immediately known.'),
  'Clockwise viewed from outside each face: U R F D L B. Apostrophe=counterclockwise; 2=half-turn. Facelets row-major; U top borders B, D top borders F, side top borders U. Letters are center colors.',
  'FACELETS: '+JSON.stringify(cubeFacelets(cube)),
  'MATCHING_STICKERS: '+cube.progress()+'/54. LAST_ACCEPTED_MOVES: '+(previous.slice(-12).join(' ')||'none'),
  ...(feedback?['FEEDBACK: '+feedback]:[]),
  'REMAINING_MS: '+Math.max(0,Math.floor(remainingMs)),
  'REQUEST_DEADLINE_MS: '+Math.max(0,Math.floor(requestMs))+'; TARGET_SECONDS: '+target+'; REMAINING_MOVES: '+remainingMoves,
  'Return 1–'+limit+' sequential moves now. Do not repeat an earlier ineffective sequence. The server will apply your batch and return the new position. Output exactly two lines, no prose:',
  'DECISION_ID: '+id,
  'MOVES: <space-separated face turns; replace this placeholder>',
 ].join('\n');
}
export function parseFastCubeReply(raw:string,id:string,maxMoves:number):string[]|null{
 if(raw.length>32768)return null;
 let text=raw.trim();
 const fenced=/^\x60\x60\x60(?:text|json)?[ \t]*\r?\n([\s\S]*?)\r?\n\x60\x60\x60$/i.exec(text);
 if(fenced)text=fenced[1].trim();
 const match=/^DECISION_ID:[ \t]+([a-f0-9-]+)[ \t]*\r?\n([\s\S]+)$/i.exec(text);
 if(!match||match[1]!==id)return null;
 const body=match[2].trim();
 let moves:unknown;
 if(body.startsWith('MOVES:')){
  const seq=body.slice(6).trim();
  if(!/^[RLUDFB](?:'|2)?(?:[ \t]+[RLUDFB](?:'|2)?)*$/.test(seq))return null;
  moves=seq.split(/[ \t]+/);
 }else if(body.startsWith('ACTION:')){
  try{const parsed=cubeActionSchema.safeParse(JSON.parse(body.slice(7)));if(!parsed.success)return null;moves=parsed.data.moves}catch{return null}
 }else return null;
 const parsed=z.array(cubeMoveSchema).min(1).max(Math.min(80,maxMoves)).safeParse(moves);
 return parsed.success?parsed.data:null;
}
// Solo has no game-level time, move or request budget.
export function cubeSoloPrompt(cube:Cube,id:string,elapsedMs:number,previous:string[],feedback?:string){
 return [
  'Independent Rubik 3x3 solve. Solve the actual current cube without external tools. There is no total time, move or request limit. Return useful consecutive turns promptly; do not invent a solved state.',
  'Face notation: U R F D L B clockwise viewed from outside; apostrophe counterclockwise, 2 half-turn. Facelets row-major; U top borders B, D top borders F, side top borders U. Each letter is the fixed center color.',
  'FACELETS: '+JSON.stringify(cubeFacelets(cube)),
  'MATCHING_STICKERS: '+cube.progress()+'/54; ELAPSED_MS: '+Math.max(0,Math.floor(elapsedMs))+'; TOTAL_APPLIED_MOVES: '+previous.length,
  'LAST_ACCEPTED_MOVES: '+(previous.slice(-24).join(' ')||'none'),
  ...(feedback?['FEEDBACK: '+feedback]:[]),
  'Plan several consecutive moves together. For a near-solved cube, reason about the exact misplaced pieces and inverse turns rather than applying a generic algorithm blindly. Avoid repeating ineffective sequences. Return 1–80 legal turns per message; the server applies them and gives you the new state. The message size bound is not a total solve limit.',
  'Output exactly two lines, no prose:','DECISION_ID: '+id,'MOVES: <space-separated face turns; replace this placeholder>',
 ].join('\n');
}
export type CubeTimelinePoint={atMs:number;moveCount:number};
export function cubeElapsedMs(lane:Pick<CubeLane,'elapsedMs'|'elapsedSince'>,now=Date.now()){
 return Math.max(0,(lane.elapsedMs??0)+(lane.elapsedSince===undefined?0:Math.max(0,now-lane.elapsedSince)));
}
export function cubeReplayMoveCount(points:readonly CubeTimelinePoint[],atMs:number){
 let low=0,high=points.length;
 while(low<high){const mid=Math.floor((low+high)/2);if(points[mid].atMs<=atMs)low=mid+1;else high=mid}
 return low?points[low-1].moveCount:0;
}
export type CubeLanePhase='queued'|'connecting'|'dispatching'|'waiting'|'provider_wait'|'reasoning'|'answering'|'checking'|'cooldown'|'stopping'|'done';
export type CubeLaneStatus='waiting'|'solving'|'solved'|'dnf'|'error'|'cancelled';
export type CubeLane={participantId:string;status:CubeLaneStatus;board:Cubie[];progress:number;moves:string[];requests:number;invalidReplies:number;timeMs?:number;errorCode?:string;phase?:CubeLanePhase;activeMs?:number;activeSince?:number;timeouts?:number;rateRetries?:number;retryAt?:number;rateUntil?:number;rateScope?:string;rateOrigin?:'provider'|'cached';rateObservedAt?:number;rateAccountKey?:string;lastIssue?:string;elapsedMs?:number;elapsedSince?:number;timeline?:CubeTimelinePoint[]};
export type CubeRound={index:number;initial:Cubie[];startedAt?:number;finishedAt?:number;lanes:CubeLane[]};
export type CubeStartCooldown={participantId:string;scope:string;until:number};
export type CubeEntrant={id:string;displayName:string;modelId?:string;profileId?:string;color?:string};
export type CubeRaceStatus='draft'|'preparing'|'running'|'completed'|'cancelled'|'interrupted';
export type CubeRace={id:string;title:string;format:CubeConfig['format'];limitSeconds:number|null;seed?:string;seedHash:string;status:CubeRaceStatus;createdAt:number;rulesVersion:string;entrants:CubeEntrant[];rounds:CubeRound[];errorCode?:string;settings?:CubeSettings};
export type CubeStanding={participantId:string;solved:number;bestMs:number|null;averageMs:number|null;complete:boolean;rank:number|null;bestMoves?:number|null};
export function cubeStandings(race:Pick<CubeRace,'format'|'entrants'|'rounds'|'status'|'settings'>):CubeStanding[]{
 const count=race.format==='ao5'?5:1;
 const rows=race.entrants.map(p=>{
  const attempts=race.rounds.map(r=>r.lanes.find(l=>l.participantId===p.id));
  const times=attempts.filter(l=>l?.status==='solved'&&typeof l.timeMs==='number').map(l=>l!.timeMs!).sort((a,b)=>a-b);
  const complete=attempts.length===count&&attempts.every(l=>l?.status==='solved'||l?.status==='dnf');
  // One DNF is discarded as the worst. At least four valid solves for an Ao5.
  const averageMs=race.format==='ao5'&&complete&&times.length>=4?Math.round(times.slice(1,4).reduce((a,b)=>a+b,0)/30)*10:null;
  const bestMoves=race.settings?.mode==='fewest'?attempts.filter(l=>l?.status==='solved').map(l=>l!.moves.length).sort((a,b)=>a-b)[0]??null:undefined;
  return {participantId:p.id,solved:times.length,bestMs:times[0]??null,averageMs,complete,rank:null,...(bestMoves!==undefined?{bestMoves}:{})} as CubeStanding;
 });
 const fewest=race.settings?.mode==='fewest';
 const metric=(x:CubeStanding)=>fewest?x.bestMoves??null:race.format==='ao5'?x.averageMs:x.bestMs;
 rows.sort((a,b)=>(metric(a)??Infinity)-(metric(b)??Infinity)||(a.bestMs??Infinity)-(b.bestMs??Infinity)||a.participantId.localeCompare(b.participantId));
 if(race.status==='completed'&&race.settings?.mode!=='solo')for(let i=0;i<rows.length;i++){const row=rows[i],prev=rows[i-1];if(!row.complete||metric(row)===null)continue;row.rank=prev&&metric(prev)===metric(row)&&(fewest||prev.bestMs===row.bestMs)?prev.rank:i+1;}
 return rows;
}
