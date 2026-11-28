import { z } from 'zod';
import { defineGame, draw, emptyConfig, illegal, ongoing, other, win, type GameState, type Pair, type Seat } from '../game.js';
const W=10,N=100;
const lakes=[42,43,46,47,52,53,56,57];
// 0 flag, 1 spy, 2 scout, 3 miner, 4–10 ordinary ranks, 11 bomb.
const counts=[1,1,8,5,4,4,4,3,2,1,1,6];
const inventory=counts.flatMap((n,rank)=>Array<number>(n).fill(rank));
interface Piece {seat:Seat;rank:number;revealed:boolean;moved:boolean}
interface Move {type:'move';from:number;to:number}
interface Setup {type:'setup';ranks:number[]}
type Action=Move|Setup;
interface Battle {from:number;to:number;attacker:number;defender:number;seat:Seat;outcome:'attacker'|'defender'|'both'}
interface Track {from:number;to:number;count:number}
interface Stratego extends GameState {board:(Piece|null)[];ready:Pair<boolean>;ply:number;quiet:number;track:Pair<Track|null>;last:Move|null;battle:Battle|null;captured:Pair<number[]>}
function destination(i:number,dx:number,dy:number,n:number){const x=i%W+dx*n,y=Math.floor(i/W)+dy*n;return x>=0&&x<W&&y>=0&&y<W?y*W+x:-1;}
function moves(s:Stratego,seat:Seat):Move[]{const result:Move[]=[];for(let from=0;from<N;from++){
  const p=s.board[from];if(p?.seat!==seat||p.rank===0||p.rank===11)continue;
  for(const [dx,dy] of [[1,0],[-1,0],[0,1],[0,-1]])for(let n=1;n<=(p.rank===2?9:1);n++){
    const to=destination(from,dx,dy,n);if(to<0||lakes.includes(to))break;const target=s.board[to];if(target?.seat===seat)break;
    const track=s.track[seat];if(!(track&&track.from===to&&track.to===from&&track.count>=3))result.push({type:'move',from,to});if(target)break;
  }}return result;}
function visible(s:Stratego,seat?:Seat){return s.board.map(p=>p===null?null:{seat:p.seat,moved:p.moved,rank:p.revealed||p.seat===seat||s.result.status!=='ongoing'?p.rank:null});}
function publicView(s:Stratego){return {board:s.ready.every(Boolean)?visible(s):Array(N).fill(null),ready:[...s.ready],lakes:[...lakes],captured:s.captured.map(p=>[...p]),turn:s.turn,ply:s.ply,last:s.last,battle:s.battle,phase:s.ready.every(Boolean)?'play':'setup',width:W};}
export const stratego=defineGame<Stratego,Action,Record<string,never>>({id:'stratego',title:'Стратего · Classic (Arena)',sides:['Красные','Синие'],config:emptyConfig,
  action:z.discriminatedUnion('type',[z.strictObject({type:z.literal('setup'),ranks:z.array(z.number().int().min(0).max(11)).length(40)}),z.strictObject({type:z.literal('move'),from:z.number().int().min(0).max(99),to:z.number().int().min(0).max(99)})]),
  create:players=>({players,turn:0,result:ongoing,board:Array(N).fill(null),ready:[false,false],ply:0,quiet:0,track:[null,null],last:null,battle:null,captured:[[],[]]}),
  publicView,privateView:(s,seat)=>({ownBoard:visible(s,seat).map(p=>!s.ready.every(Boolean)&&p?.seat!==seat?null:p),inventory:[...counts],setupOrder: Array.from({length:40},(_,i)=>seat===0?i:99-i),ownTrack:s.track[seat]}),
  legal:s=>s.ready.every(Boolean)?{choices:moves(s,s.turn)}:{bounds:{phase:'setup',ranks:[...inventory],order:Array.from({length:40},(_,i)=>s.turn===0?i:99-i)}},
  step(s,a):Stratego{
    if(a.type==='setup'){
      if(s.ready[s.turn]||s.ready.every(Boolean)||a.ranks.length!==40||counts.some((n,r)=>a.ranks.filter(k=>k===r).length!==n))return illegal();
      const board=[...s.board];a.ranks.forEach((rank,i)=>{board[s.turn===0?i:99-i]={seat:s.turn,rank,revealed:false,moved:false};});const ready:Pair<boolean>=[...s.ready];ready[s.turn]=true;
      const n:Stratego={...s,board,ready,turn:other(s.turn)};if(ready.every(Boolean)&&!moves(n,n.turn).length)n.result=win(n.players[other(n.turn)],'NO_LEGAL_MOVE');return n;
    }
    if(!s.ready.every(Boolean)||!moves(s,s.turn).some(m=>m.from===a.from&&m.to===a.to))return illegal();
    const board=s.board.map(p=>p?{...p}:null),p=board[a.from]!,q=board[a.to],captured:Pair<number[]>=[[...s.captured[0]],[...s.captured[1]]],track:Pair<Track|null>=[...s.track];
    const t=track[s.turn];track[s.turn]={from:a.from,to:a.to,count:t?.from===a.to&&t.to===a.from?t.count+1:1};p.moved=true;
    if(Math.abs(a.from%W-a.to%W)+Math.abs(Math.floor(a.from/W)-Math.floor(a.to/W))>1)p.revealed=true;
    board[a.from]=null;let battle:Battle|null=null,result:GameState['result']=ongoing;
    if(!q)board[a.to]=p;else{
      const outcome:Battle['outcome']=q.rank===0||q.rank===11&&p.rank===3||p.rank===1&&q.rank===10?'attacker':q.rank===11?'defender':p.rank===q.rank?'both':p.rank>q.rank?'attacker':'defender';
      battle={from:a.from,to:a.to,attacker:p.rank,defender:q.rank,seat:s.turn,outcome};p.revealed=true;q.revealed=true;
      if(outcome!=='defender')captured[q.seat].push(q.rank);if(outcome!=='attacker')captured[p.seat].push(p.rank);
      board[a.to]=outcome==='attacker'?p:outcome==='defender'?q:null;if(q.rank===0)result=win(s.players[s.turn],'FLAG');
    }
    const n:Stratego={...s,board,captured,track,last:a,battle,turn:other(s.turn),ply:s.ply+1,quiet:battle?0:s.quiet+1,result};
    if(result.status==='ongoing'&&!moves(n,n.turn).length)n.result=win(n.players[s.turn],'NO_LEGAL_MOVE');
    // Arena limit is a draw rather than granting victory for material in a hidden-information game.
    if(n.result.status==='ongoing'&&(n.ply>=300||n.quiet>=100))n.result=draw('MOVE_LIMIT');return n;
  },
  rules:()=> 'Стратего Classic: 10×10, index=y*10+x, y снизу. Две армии по 40 фигур. ACTION setup: ranks — 40 чисел в порядке setupOrder; состав строго по inventory (индекс — ранг, значение — количество). 0 флаг, 1 шпион, 2 разведчик, 3 сапёр, 4 сержант, 5 лейтенант, 6 капитан, 7 майор, 8 полковник, 9 генерал, 10 маршал, 11 бомба. Расстановка соперника скрыта. После обеих расстановок ACTION move: from,to. Флаг и бомбы неподвижны. Разведчик движется на любое число свободных клеток по прямой; остальные на одну. Озёра непроходимы. При атаке больший ранг побеждает, равные уничтожаются; сапёр обезвреживает бомбу, шпион побеждает маршала только при своей атаке. Сражение открывает оба ранга; длинный ход выдаёт разведчика. Нельзя делать больше трёх последовательных переходов между одной парой клеток. Захват флага или отсутствие легального хода у соперника — победа. Arena: без сложной турнирной трактовки преследования; 300 полуходов или 100 без боя — ничья.',
  events:(s,n)=>n.ply===s.ply?[{type:'setup_committed',seat:s.turn}]:[{type:'move',...n.last,battle:n.battle}],
});
