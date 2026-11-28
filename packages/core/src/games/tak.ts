import { z } from 'zod';
import { defineGame, draw, emptyConfig, illegal, ongoing, other, win, type GameState, type Pair, type Seat } from '../game.js';
const W=5, N=W*W;
const range=(n:number)=>Array.from({length:n},(_,i)=>i);
const directions=['N','E','S','W'] as const;
type Direction=typeof directions[number];
type Kind='flat'|'wall'|'cap';
interface Stone {seat:Seat;kind:Kind}
interface Place {type:'place';index:number;kind:Kind}
interface Spread {type:'spread';from:number;direction:Direction;drops:number[]}
type Action=Place|Spread;
interface Tak extends GameState {board:Stone[][];reserve:Pair<number>;caps:Pair<number>;ply:number;quiet:number;last:number[];score?:Pair<number>}
const top=(b:Stone[][],i:number)=>b[i].at(-1);
function neighbor(i:number,d:Direction){const x=i%W,y=Math.floor(i/W),[dx,dy]=({N:[0,1],E:[1,0],S:[0,-1],W:[-1,0]}[d]);return x+dx>=0&&x+dx<W&&y+dy>=0&&y+dy<W?i+dx+dy*W:-1;}
function road(board:Stone[][],seat:Seat){const isRoad=(i:number)=>{const t=top(board,i);return t?.seat===seat&&t.kind!=='wall';};
  return [false,true].some(vertical=>{const q=range(W).map(i=>vertical?i:i*W).filter(isRoad),seen=new Set(q);
    for(let k=0;k<q.length;k++){const i=q[k];if(vertical?Math.floor(i/W)===W-1:i%W===W-1)return true;for(const d of directions){const j=neighbor(i,d);if(j>=0&&!seen.has(j)&&isRoad(j)){seen.add(j);q.push(j);}}}return false;});}
function choices(s:Tak):Action[]{const result:Action[]=[];
  for(let i=0;i<N;i++){if(!s.board[i].length){const seat=s.ply<2?other(s.turn):s.turn;if(s.reserve[seat])result.push({type:'place',index:i,kind:'flat'});if(s.ply>=2){if(s.reserve[s.turn])result.push({type:'place',index:i,kind:'wall'});if(s.caps[s.turn])result.push({type:'place',index:i,kind:'cap'});}continue;}
    const t=top(s.board,i)!;if(s.ply<2||t.seat!==s.turn)continue;
    for(const direction of directions){const walk=(current:number,left:number,drops:number[])=>{const next=neighbor(current,direction);if(next<0)return;const target=top(s.board,next);if(target?.kind==='cap')return;if(target?.kind==='wall'){if(left===1&&t.kind==='cap')result.push({type:'spread',from:i,direction,drops:[...drops,1]});return;}
        for(let count=1;count<=left;count++){const sequence=[...drops,count];if(count===left)result.push({type:'spread',from:i,direction,drops:sequence});else walk(next,left-count,sequence);}};
      for(let carry=1;carry<=Math.min(W,s.board[i].length);carry++)walk(i,carry,[]);}
  }return result;}
function apply(s:Tak,a:Action):Tak{
  const board=s.board.map(stack=>stack.map(p=>({...p}))),reserve:Pair<number>=[...s.reserve],caps:Pair<number>=[...s.caps];let last:number[],quiet=s.quiet+1;
  if(a.type==='place'){const seat=s.ply<2?other(s.turn):s.turn;if(board[a.index].length||s.ply<2&&a.kind!=='flat'||(a.kind==='cap'?caps[seat]:reserve[seat])<=0)return illegal();
    if(a.kind==='cap')caps[seat]--;else reserve[seat]--;board[a.index].push({seat,kind:a.kind});last=[a.index];quiet=0;
  }else{const carry=a.drops.reduce((x,y)=>x+y,0);if(s.ply<2||!a.drops.length||a.drops.some(x=>!Number.isInteger(x)||x<=0)||carry>W||carry>board[a.from].length||top(board,a.from)?.seat!==s.turn)return illegal();
    const moving=board[a.from].splice(-carry);last=[a.from];let i=a.from;
    for(let j=0;j<a.drops.length;j++){i=neighbor(i,a.direction);if(i<0)return illegal();const target=top(board,i),count=a.drops[j];if(target?.kind==='cap')return illegal();if(target?.kind==='wall'){if(j!==a.drops.length-1||moving.length!==1||moving[0].kind!=='cap'||count!==1)return illegal();target.kind='flat';quiet=0;}board[i].push(...moving.splice(0,count));last.push(i);}
  }
  let result:GameState['result']=ongoing,score:Pair<number>|undefined;
  if(road(board,s.turn))result=win(s.players[s.turn],'ROAD');else if(road(board,other(s.turn)))result=win(s.players[other(s.turn)],'ROAD');
  else if(board.every(b=>b.length)||reserve.some((r,i)=>r+caps[i]===0)){
    score=[0,0];for(let i=0;i<N;i++){const t=top(board,i);if(t?.kind==='flat')score[t.seat]++;}result=score[0]===score[1]?draw('EQUAL_FLATS'):win(s.players[score[0]>score[1]?0:1],'FLATS');
  }else if(quiet>=50||s.ply>=299)result=draw('MOVE_LIMIT');
  return {...s,board,reserve,caps,ply:s.ply+1,turn:other(s.turn),quiet,last,score,result};
}
export const tak=defineGame<Tak,Action,Record<string,never>>({id:'tak',title:'Так · 5×5',sides:['Светлые','Тёмные'],config:emptyConfig,
  action:z.discriminatedUnion('type',[z.strictObject({type:z.literal('place'),index:z.number().int().min(0).max(24),kind:z.enum(['flat','wall','cap'])}),z.strictObject({type:z.literal('spread'),from:z.number().int().min(0).max(24),direction:z.enum(directions),drops:z.array(z.number().int().min(1).max(5)).min(1).max(5)})]),
  create:players=>({players,turn:0,result:ongoing,board:range(N).map(()=>[]),reserve:[21,21],caps:[1,1],ply:0,quiet:0,last:[]}),
  publicView:s=>({board:structuredClone(s.board),reserve:[...s.reserve],caps:[...s.caps],turn:s.turn,ply:s.ply,last:[...s.last],score:s.score,width:W}),legal:s=>({choices:choices(s)}),step:apply,
  rules:()=> 'Tak 5×5, index=y*5+x, y снизу. У каждого 21 обычный камень и один cap. Первые два хода — flat цвета соперника. Затем place: index и kind (flat/wall/cap) на пустую клетку. spread: from, direction N(+y)/E(+x)/S/W, drops — сколько камней оставляется в каждой последовательной клетке. Верхний камень определяет владельца стопки. Поднять до 5 верхних, оставляя снизу переносимой стопки хотя бы один на каждой клетке. Нельзя класть на cap или wall; только один оставшийся cap может расплющить wall последним шагом. Дорога из своих верхних flat/cap соединяет любые противоположные края ортогонально. Если обе дороги возникли одновременно, выигрывает сделавший ход. Иначе заполненное поле или исчерпание резерва — сравнение количества верхних flat (без komi). Ничья после 50 полуходов без размещения/расплющивания либо 300 полуходов всего.',
  events:(_s,n)=>[{type:'tak_move',path:n.last,reserve:n.reserve,caps:n.caps}]});
