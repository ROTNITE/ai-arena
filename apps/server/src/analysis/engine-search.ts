import {games} from '../../../../packages/core/src/registry.js';
import {draughtsMoves,draughtsPositionKey} from '../../../../packages/core/src/games/draughts.js';
import {other,type GameState,type Seat} from '../../../../packages/core/src/game.js';
import {random} from '../../../../packages/core/src/random.js';
import type {EngineProfile} from '../../../../packages/shared/src/engine-profiles.js';
import {SearchBudget,exhausted,MATE} from './math.js';
type Piece={seat:Seat;king:boolean};
type DState=GameState&{board:(Piece|null)[];quiet:number;repetitions:Record<string,number>};
const cell=(i:number)=>String.fromCharCode(97+i%8)+(Math.floor(i/8)+1);
export function mistakeChoice(state:GameState,profile:EngineProfile,seed:string){
  const moves=games[profile.game].getLegalActions(state,state.players[state.turn]).choices?.filter(a=>(a as {type:string}).type==='move')??[];
  const rng=random(seed);
  return moves.length&&(moves.length===1||rng()/2**32<profile.mistake)?moves[rng()%moves.length]:undefined;
}
export function chooseDraughts(state:GameState,profile:EngineProfile,seed:string){
  const weak=mistakeChoice(state,profile,seed);if(weak)return weak;
  const s=state as DState,visits={...s.repetitions};
  const budget=new SearchBudget(profile.nodes,performance.now()+profile.ms);
  function score(cells:DState['board'],turn:Seat){
    return cells.reduce((sum,p,i)=>{if(!p)return sum;const x=i%8,y=Math.floor(i/8),advance=p.seat===0?y:7-y,center=7-Math.abs(x-3.5)-Math.abs(y-3.5);
      return sum+(p.seat===turn?1:-1)*(p.king?310+center*6:100+advance*4+center*4+(advance===0?9:0));},0);
  }
  type Route=ReturnType<typeof draughtsMoves>[number];
  function next(cells:DState['board'],turn:Seat,m:Route){const b=[...cells];b[m.path[0]]=null;for(const c of m.captured)b[c]=null;b[m.path.at(-1)!]={seat:turn,king:m.king};return b;}
  function search(cells:DState['board'],turn:Seat,depth:number,alpha:number,beta:number,ply:number,quiet:number,extension:number):number{
    budget.tick();const legal=draughtsMoves(cells,turn);if(!legal.length)return -MATE+ply;if(quiet>=80)return 0;
    if(depth===0&&(!legal[0].captured.length||extension===0))return score(cells,turn);
    let best=-Infinity;
    for(const m of legal.sort((a,b)=>b.captured.length-a.captured.length||Number(b.king)-Number(a.king))){
      const b=next(cells,turn,m),key=draughtsPositionKey(b,other(turn)),q=m.captured.length||m.king&&!cells[m.path[0]]?.king?0:quiet+1;
      visits[key]=(visits[key]??0)+1;
      let v:number;try{v=visits[key]>=3?0:-search(b,other(turn),Math.max(0,depth-1),-beta,-alpha,ply+1,q,depth>0?extension:extension-1);}
      finally{if(--visits[key]===0)delete visits[key];}
      best=Math.max(best,v);alpha=Math.max(alpha,v);if(alpha>=beta)break;
    }return best;
  }
  const root=draughtsMoves(s.board,s.turn);if(!root.length)throw new Error('No legal move');
  let best=root[0];
  for(let d=1;d<=profile.depth;d++){
    let value=-Infinity,candidate=best;
    try{for(const m of [best,...root.filter(m=>m!==best)]){
      const b=next(s.board,s.turn,m),key=draughtsPositionKey(b,other(s.turn)),q=m.captured.length||m.king&&!s.board[m.path[0]]?.king?0:s.quiet+1;
      visits[key]=(visits[key]??0)+1;let v:number;
      try{v=visits[key]>=3?0:-search(b,other(s.turn),d-1,-Infinity,-value,1,q,5);}finally{if(--visits[key]===0)delete visits[key];}
      if(v>value){value=v;candidate=m;}
    }best=candidate;if(Math.abs(value)>MATE-100)break;}
    catch(e){if(e!==exhausted)throw e;break;}
  }return {type:'move',path:best.path.map(cell)};
}
