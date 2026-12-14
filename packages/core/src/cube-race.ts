import {z} from 'zod';
import {Cube,scramble,type Cubie,type Face} from './cubic-engine.js';
import {random} from './random.js';
export const cubeRulesVersion='cubic-race-v1';
export const maxCubeParticipants=8;
export const cubeConfigSchema=z.strictObject({
 title:z.string().trim().min(1).max(120),
 participantIds:z.array(z.string().uuid()).min(2).max(maxCubeParticipants).refine(v=>new Set(v).size===v.length,'Участники должны быть уникальны'),
 format:z.enum(['single','ao5']).default('ao5'),
 limitSeconds:z.number().int().min(15).max(600).default(180),
 seed:z.string().trim().min(1).max(128).optional(),
});
export type CubeConfig=z.infer<typeof cubeConfigSchema>;
export const cubeMoveSchema=z.string().regex(/^[RLUDFB](?:'|2)?$/);
export const cubeActionSchema=z.strictObject({moves:z.array(cubeMoveSchema).min(1).max(80)});
export const cubeMaxMoves=400;
export const cubeMaxRequests=24;
export function cubeScramble(seed:string,round:number):string[]{
 for(let attempt=0;attempt<100;attempt++){
  const next=random(JSON.stringify([cubeRulesVersion,seed,round,attempt]));
  const moves=scramble(22,()=>next()/2**32);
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
export type CubeLaneStatus='waiting'|'solving'|'solved'|'dnf'|'error'|'cancelled';
export type CubeLane={participantId:string;status:CubeLaneStatus;board:Cubie[];progress:number;moves:string[];requests:number;invalidReplies:number;timeMs?:number;errorCode?:string};
export type CubeRound={index:number;initial:Cubie[];startedAt?:number;finishedAt?:number;lanes:CubeLane[]};
export type CubeEntrant={id:string;displayName:string;modelId?:string;profileId?:string;color?:string};
export type CubeRaceStatus='draft'|'preparing'|'running'|'completed'|'cancelled'|'interrupted';
export type CubeRace={id:string;title:string;format:CubeConfig['format'];limitSeconds:number;seed?:string;seedHash:string;status:CubeRaceStatus;createdAt:number;rulesVersion:string;entrants:CubeEntrant[];rounds:CubeRound[];errorCode?:string};
export type CubeStanding={participantId:string;solved:number;bestMs:number|null;averageMs:number|null;complete:boolean;rank:number|null};
export function cubeStandings(race:Pick<CubeRace,'format'|'entrants'|'rounds'|'status'>):CubeStanding[]{
 const count=race.format==='ao5'?5:1;
 const rows=race.entrants.map(p=>{
  const attempts=race.rounds.map(r=>r.lanes.find(l=>l.participantId===p.id));
  const times=attempts.filter(l=>l?.status==='solved'&&typeof l.timeMs==='number').map(l=>l!.timeMs!).sort((a,b)=>a-b);
  const complete=attempts.length===count&&attempts.every(l=>l?.status==='solved'||l?.status==='dnf');
  // One DNF is discarded as the worst. At least four valid solves for an Ao5.
  const averageMs=race.format==='ao5'&&complete&&times.length>=4?Math.round(times.slice(1,4).reduce((a,b)=>a+b,0)/30)*10:null;
  return {participantId:p.id,solved:times.length,bestMs:times[0]??null,averageMs,complete,rank:null} as CubeStanding;
 });
 const metric=(x:CubeStanding)=>race.format==='ao5'?x.averageMs:x.bestMs;
 rows.sort((a,b)=>(metric(a)??Infinity)-(metric(b)??Infinity)||(a.bestMs??Infinity)-(b.bestMs??Infinity)||b.solved-a.solved||a.participantId.localeCompare(b.participantId));
 if(race.status==='completed')for(let i=0;i<rows.length;i++){const row=rows[i],prev=rows[i-1];if(!row.complete||metric(row)===null)continue;row.rank=prev&&metric(prev)===metric(row)&&prev.bestMs===row.bestMs?prev.rank:i+1;}
 return rows;
}
