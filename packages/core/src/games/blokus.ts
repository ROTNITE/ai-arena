import { z } from 'zod';
import { defineGame, draw, emptyConfig, illegal, ongoing, other, win, type GameState, type Pair, type Seat } from '../game.js';
const W=14,N=W*W;
type Point=[number,number];
const orth:Point[]=[[1,0],[-1,0],[0,1],[0,-1]],diag:Point[]=[[1,1],[-1,1],[1,-1],[-1,-1]];
const index=(x:number,y:number)=>x>=0&&x<W&&y>=0&&y<W?y*W+x:-1;
const adjacent=(i:number,dirs:Point[])=>dirs.map(([dx,dy])=>index(i%W+dx,Math.floor(i/W)+dy)).filter(i=>i>=0);
const normalize=(shape:Point[]):Point[]=>{const minX=Math.min(...shape.map(p=>p[0])),minY=Math.min(...shape.map(p=>p[1]));return shape.map(([x,y]):Point=>[x-minX,y-minY]).sort((a,b)=>a[1]-b[1]||a[0]-b[0]);};
const shapeKey=(p:Point[])=>JSON.stringify(p);
function variants(shape:Point[]){const out=new Map<string,Point[]>();for(const flip of [1,-1])for(let rot=0;rot<4;rot++){
  const v=normalize(shape.map(([x,y]):Point=>{x*=flip;for(let i=0;i<rot;i++)[x,y]=[-y,x];return [x,y];}));out.set(shapeKey(v),v);}
  return [...out.entries()].sort((a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:0).map(([,p])=>p);
}
// Enumerate the 21 free polyominoes (orders 1–5) rather than hand-code shapes.
function allPieces(){let level:Point[][]=[[[0,0]]];const all=[...level];for(let n=2;n<=5;n++){
  const next=new Map<string,Point[]>();for(const p of level)for(const [x,y] of p)for(const [dx,dy] of orth){const a=x+dx,b=y+dy;if(p.some(q=>q[0]===a&&q[1]===b))continue;const canonical=variants([...p,[a,b]])[0];next.set(shapeKey(canonical),canonical);}
  level=[...next.entries()].sort((a,b)=>a[0]<b[0]?-1:a[0]>b[0]?1:0).map(([,p])=>p);all.push(...level);
 }return all;}
const pieces=allPieces(),orientations=pieces.map(variants),pieceIds=pieces.map((_,i)=>i);
const starts:Pair<number>=[4*W+4,9*W+9];
interface Placement {type:'place';piece:number;orientation:number;index:number}
type Action=Placement|{type:'pass'};
interface Blokus extends GameState {board:(Seat|null)[];remaining:Pair<number[]>;passed:Pair<boolean>;last:Pair<number|null>;lastCells:number[];score:Pair<number>}
function footprint(a:Placement){const shape=orientations[a.piece]?.[a.orientation];if(!shape)return [];const out=shape.map(([dx,dy])=>index(a.index%W+dx,Math.floor(a.index/W)+dy));return out.includes(-1)?[]:out;}
function playable(s:Blokus,a:Placement,seat:Seat){if(!s.remaining[seat].includes(a.piece))return false;const cells=footprint(a);if(!cells.length||cells.some(i=>s.board[i]!==null||adjacent(i,orth).some(j=>s.board[j]===seat)))return false;
  return s.remaining[seat].length===21?cells.includes(starts[seat]):cells.some(i=>adjacent(i,diag).some(j=>s.board[j]===seat));}
function moves(s:Blokus,seat:Seat,firstOnly=false):Placement[]{const out:Placement[]=[];if(s.passed[seat])return out;
  const frontier=s.remaining[seat].length===21?[starts[seat]]:s.board.flatMap((v,i)=>v===null&&adjacent(i,diag).some(j=>s.board[j]===seat)&&!adjacent(i,orth).some(j=>s.board[j]===seat)?[i]:[]);
  for(const piece of s.remaining[seat])for(let orientation=0;orientation<orientations[piece].length;orientation++){
    const shape=orientations[piece][orientation],seen=new Set<number>();for(const f of frontier)for(const [dx,dy] of shape){const i=index(f%W-dx,Math.floor(f/W)-dy);if(i<0||seen.has(i))continue;seen.add(i);const a:Placement={type:'place',piece,orientation,index:i};if(playable(s,a,seat)){out.push(a);if(firstOnly)return out;}}
  }return out;}
function points(remaining:number[],last:number|null){return remaining.length?-remaining.reduce((sum,i)=>sum+pieces[i].length,0):last===0?20:15;}
export const blokus=defineGame<Blokus,Action,Record<string,never>>({id:'blokus',title:'Блокус Duo · 14×14',sides:['Фиолетовые','Оранжевые'],config:emptyConfig,
  action:z.discriminatedUnion('type',[z.strictObject({type:z.literal('place'),piece:z.number().int().min(0).max(20),orientation:z.number().int().min(0).max(7),index:z.number().int().min(0).max(N-1)}),z.strictObject({type:z.literal('pass')})]),
  create:players=>({players,turn:0,result:ongoing,board:Array(N).fill(null),remaining:[[...pieceIds],[...pieceIds]],passed:[false,false],last:[null,null],lastCells:[],score:[-89,-89]}),
  publicView:s=>({board:[...s.board],remaining:s.remaining.map(p=>[...p]),passed:[...s.passed],score:[...s.score],lastCells:[...s.lastCells],starts:[...starts],turn:s.turn,width:W}),
  humanLegal:s=>{const options=moves(s,s.turn);return options.length?{choices:options,bounds:{orientations:s.remaining[s.turn].map(piece=>({piece,orientations:orientations[piece]}))}}:{choices:[{type:'pass'}]};},
  legal:s=>{const options=moves(s,s.turn);return options.length?{choices:options.slice(0,100),bounds:{total:options.length,choicesAreExamples:options.length>100,allLegalPlacementsAccepted:true,orientations:s.remaining[s.turn].map(piece=>({piece,orientations:orientations[piece]}))}}:{choices:[{type:'pass'}]};},
  step(s,a):Blokus{const board=[...s.board],remaining:Pair<number[]>=[[...s.remaining[0]],[...s.remaining[1]]],passed:Pair<boolean>=[...s.passed],last:Pair<number|null>=[...s.last];let lastCells:number[]=[];
    if(a.type==='pass'){if(moves(s,s.turn,true).length)return illegal();passed[s.turn]=true;}else{if(s.passed[s.turn]||!playable(s,a,s.turn))return illegal();lastCells=footprint(a);for(const i of lastCells)board[i]=s.turn;remaining[s.turn]=remaining[s.turn].filter(i=>i!==a.piece);last[s.turn]=a.piece;if(!remaining[s.turn].length)passed[s.turn]=true;}
    const score:Pair<number>=[points(remaining[0],last[0]),points(remaining[1],last[1])];const turn=passed[other(s.turn)]?s.turn:other(s.turn);
    return {...s,board,remaining,passed,last,lastCells,score,turn,result:passed.every(Boolean)?score[0]===score[1]?draw('EQUAL_SCORE'):win(s.players[score[0]>score[1]?0:1],'POLYOMINO_SCORE'):ongoing};},
  rules:()=> 'Blokus Duo 14×14. index=y*14+x, y снизу. 21 уникальное полимино из 1–5 квадратов. У каждого своя стартовая точка: 60 или 135. Первый ход должен покрывать свою точку. ACTION place: piece (0–20), orientation (номер варианта в bounds.orientations), index (нижняя левая клетка нормализованной фигуры). Каждый квадрат ориентации [dx,dy] добавляется к index. Свои фигуры касаются углами, никогда сторонами; чужие могут касаться любым способом. Перекрытия и выход за поле запрещены. choices содержит до 100 примеров легальных ходов; разрешены и другие подходящие размещения по ориентациям. pass только если нет ходов, после него игрок пропускает остаток партии. Очки: минус число несыгранных квадратов, +15 за все фигуры и +5 если последней был квадрат 1×1. Больше очков — победа.',
  events:(s,n)=>[{type:n.lastCells.length?'polyomino':'pass',seat:s.turn,cells:n.lastCells,score:n.score}]});
