import { z } from 'zod';
import { defineGame, draw, emptyConfig, illegal, ongoing, other, win, type GameState, type Pair, type Seat } from '../game.js';

const cells = (n:number) => Array.from({length:n},(_,i)=>i);
const index = (n:number) => z.number().int().min(0).max(n-1);
const orth = [[0,1],[1,0],[0,-1],[-1,0]];
const diag = [[1,1],[1,-1],[-1,1],[-1,-1]];
const valid = (x:number,y:number,h:number) => x>=0&&x<9&&y>=0&&y<h;
const row = (i:number) => Math.floor(i/9);
const base = (p:string) => p.replace('+','');
type Piece = {seat:Seat; kind:string};
type Board = (Piece|null)[];
type History = {key:string; checkBy:Seat|null}[];
interface Eastern extends GameState {board:Board; hands:Pair<string[]>; history:History; ply:number; last?:{from?:number;to:number};}
interface Move {type:'move';from:number;to:number;promote:boolean}
interface Drop {type:'drop';piece:'P'|'L'|'N'|'S'|'G'|'B'|'R';to:number}
type ShogiAction=Move|Drop|{type:'declare'};
type XiangqiAction={type:'move';from:number;to:number};
const copyBoard=(b:Board)=>b.map(p=>p?{...p}:null);
const key=(s:Eastern)=>JSON.stringify([s.board.map(p=>p?`${p.seat}${p.kind}`:'-'),s.hands.map(h=>[...h].sort()),s.turn]);
function initial(players:Pair<string>,shogi:boolean):Eastern {
  const h=shogi?9:10, board:Board=Array(9*h).fill(null);
  for(const seat of [0,1] as const){
    const put=(x:number,y:number,kind:string)=>{board[(seat===0?y:h-1-y)*9+(seat===0?x:8-x)]={seat,kind};};
    const back=shogi?'LNSGKGSNL':'RHEAKAEHR';
    [...back].forEach((kind,x)=>put(x,0,kind));
    if(shogi){put(1,1,'B');put(7,1,'R');cells(9).forEach(x=>put(x,2,'P'));}
    else {put(1,2,'C');put(7,2,'C');[0,2,4,6,8].forEach(x=>put(x,3,'P'));}
  }
  const state:Eastern={players,turn:0,result:ongoing,board,hands:[[],[]],history:[],ply:0};
  state.history=[{key:key(state),checkBy:null}];return state;
}
function destinations(board:Board,from:number,shogi:boolean):number[]{
  const p=board[from];if(!p)return [];const h=shogi?9:10,x=from%9,y=row(from),f=p.seat===0?1:-1, out:number[]=[];
  const add=(a:number,b:number)=>{if(!valid(a,b,h))return false;const i=b*9+a,q=board[i];if(q?.seat!==p.seat)out.push(i);return q===null;};
  const step=(vectors:number[][])=>vectors.forEach(([dx,dy])=>add(x+dx,y+dy));
  const ray=(vectors:number[][])=>{for(const [dx,dy] of vectors){for(let n=1;valid(x+dx*n,y+dy*n,h);n++){if(!add(x+dx*n,y+dy*n))break;}}};
  if(shogi){
    const gold=[[0,f],[-1,f],[1,f],[-1,0],[1,0],[0,-f]];
    switch(p.kind){
      case 'K':step([...orth,...diag]);break;
      case 'G':case '+P':case '+L':case '+N':case '+S':step(gold);break;
      case 'S':step([[0,f],[-1,f],[1,f],[-1,-f],[1,-f]]);break;
      case 'P':step([[0,f]]);break;
      case 'N':step([[-1,2*f],[1,2*f]]);break;
      case 'L':ray([[0,f]]);break;
      case 'B':ray(diag);break;
      case '+B':ray(diag);step(orth);break;
      case 'R':ray(orth);break;
      case '+R':ray(orth);step(diag);break;
    }
  }else{
    const palace=(a:number,b:number)=>a>=3&&a<=5&&(p.seat===0?b>=0&&b<=2:b>=7&&b<=9);
    switch(p.kind){
      case 'K':for(const [dx,dy] of orth)if(palace(x+dx,y+dy))add(x+dx,y+dy);
        for(let yy=y+f;valid(x,yy,h);yy+=f){const q=board[yy*9+x];if(q){if(q.kind==='K'&&q.seat!==p.seat)out.push(yy*9+x);break;}}break;
      case 'A':for(const [dx,dy] of diag)if(palace(x+dx,y+dy))add(x+dx,y+dy);break;
      case 'E':for(const [dx,dy] of diag){const a=x+2*dx,b=y+2*dy;if(valid(a,b,h)&&(p.seat===0?b<=4:b>=5)&&board[(y+dy)*9+x+dx]===null)add(a,b);}break;
      case 'H':for(const [dx,dy] of orth){if(!valid(x+dx,y+dy,h)||board[(y+dy)*9+x+dx]!==null)continue;for(const side of [-1,1])add(x+2*dx+side*dy,y+2*dy+side*dx);}break;
      case 'R':ray(orth);break;
      case 'C':for(const [dx,dy] of orth){let screen=false;for(let n=1;valid(x+n*dx,y+n*dy,h);n++){const i=(y+n*dy)*9+x+n*dx,q=board[i];if(!screen){if(q)screen=true;else out.push(i);}else if(q){if(q.seat!==p.seat)out.push(i);break;}}}break;
      case 'P':step([[0,f],...((p.seat===0?y>=5:y<=4)?[[-1,0],[1,0]]:[])]);break;
    }
  }
  return out;
}
function checked(board:Board,seat:Seat,shogi:boolean){const king=board.findIndex(p=>p?.seat===seat&&p.kind==='K');return king<0||board.some((p,i)=>p?.seat===other(seat)&&destinations(board,i,shogi).includes(king));}
function afterMove(board:Board,a:Move|XiangqiAction):Board {const b=[...board],p=b[a.from]!;b[a.from]=null;b[a.to]={...p,kind:'promote' in a&&a.promote?'+'+p.kind:p.kind};return b;}
const zone=(seat:Seat,i:number)=>seat===0?row(i)>=6:row(i)<=2;
const dead=(seat:Seat,kind:string,i:number)=>{const remaining=seat===0?8-row(i):row(i);return (kind==='P'||kind==='L')&&remaining===0||kind==='N'&&remaining<=1;};
function boardMoves(s:Eastern,shogi:boolean):Move[]{const result:Move[]=[];
  for(let from=0;from<s.board.length;from++){const p=s.board[from];if(p?.seat!==s.turn)continue;
    for(const to of destinations(s.board,from,shogi)){if(s.board[to]?.kind==='K')continue;
      const eligible=shogi&&['P','L','N','S','B','R'].includes(p.kind)&&(zone(s.turn,from)||zone(s.turn,to));
      for(const promote of eligible?(dead(s.turn,p.kind,to)?[true]:[false,true]):[false]){
        const a:Move={type:'move',from,to,promote};if(!checked(afterMove(s.board,a),s.turn,shogi))result.push(a);
      }
    }
  }return result;
}
function dropBoard(s:Eastern,piece:string,to:number):Board{const b=[...s.board];b[to]={seat:s.turn,kind:piece};return b;}
function drops(s:Eastern):Drop[]{const result:Drop[]=[];
  for(const piece of new Set(s.hands[s.turn]) as Set<Drop['piece']>){for(let to=0;to<81;to++){
    if(s.board[to]||dead(s.turn,piece,to))continue;
    if(piece==='P'&&s.board.some((p,i)=>p?.seat===s.turn&&p.kind==='P'&&i%9===to%9))continue;
    const board=dropBoard(s,piece,to);if(checked(board,s.turn,true))continue;
    // A pawn's adjacent direct check cannot be blocked by another drop.
    if(piece==='P'&&board[to+(s.turn===0?9:-9)]?.kind==='K'&&board[to+(s.turn===0?9:-9)]?.seat===other(s.turn)&&!boardMoves({...s,board,turn:other(s.turn)},true).length)continue;
    result.push({type:'drop',piece,to});
  }}return result;
}
function declaration(s:Eastern){const seat=s.turn,king=s.board.findIndex(p=>p?.seat===seat&&p.kind==='K');if(king<0||!zone(seat,king)||checked(s.board,seat,true))return false;
  const camp=s.board.flatMap((p,i)=>p?.seat===seat&&p.kind!=='K'&&zone(seat,i)?[base(p.kind)]:[]);
  const points=[...camp,...s.hands[seat]].reduce((sum,p)=>sum+(['B','R'].includes(p)?5:1),0);
  return camp.length>=10&&points>=(seat===0?28:27);
}
function shogiMoves(s:Eastern):ShogiAction[]{return [...boardMoves(s,true),...drops(s),...(declaration(s)?[{type:'declare'} as const]:[])];}
function conclude(s:Eastern,n:Eastern,shogi:boolean):Eastern{
  const inCheck=checked(n.board,n.turn,shogi);const h={key:key(n),checkBy:inCheck?s.turn:null};n.history=[...s.history,h];
  if(!(shogi?shogiMoves(n):boardMoves(n,false)).length)return {...n,result:win(s.players[s.turn],inCheck?'CHECKMATE':'NO_LEGAL_MOVE')};
  const hits=n.history.flatMap((v,i)=>v.key===h.key?[i]:[]),limit=shogi?4:3;
  if(hits.length>=limit){const span=n.history.slice(hits[hits.length-limit]+1);const checking=([0,1] as const).filter(seat=>span.filter((_,i)=>(i%2===0?n.turn:other(n.turn))===seat).every(v=>v.checkBy===seat));
    return {...n,result:checking.length===1?win(n.players[other(checking[0])],'PERPETUAL_CHECK'):draw('REPETITION')};}
  if(n.ply>= (shogi?320:240))return {...n,result:draw('MOVE_LIMIT')};return n;
}
function publicView(s:Eastern){return {board:copyBoard(s.board),hands:s.hands.map(h=>[...h].sort()),turn:s.turn,ply:s.ply,last:s.last,check:checked(s.board,s.turn,s.board.length===81),width:9,height:s.board.length/9};}
export const shogi=defineGame<Eastern,ShogiAction,Record<string,never>>({id:'shogi',title:'Сёги · 9×9',sides:['Сэнтэ','Готэ'],config:emptyConfig,
  action:z.discriminatedUnion('type',[z.strictObject({type:z.literal('move'),from:index(81),to:index(81),promote:z.boolean()}),z.strictObject({type:z.literal('drop'),piece:z.enum(['P','L','N','S','G','B','R']),to:index(81)}),z.strictObject({type:z.literal('declare')})]),
  create:players=>initial(players,true),publicView,legal:s=>({choices:shogiMoves(s)}),
  step(s,a):Eastern{if(!shogiMoves(s).some(m=>m.type===a.type&&(m.type==='declare'||m.type==='drop'&&a.type==='drop'&&m.to===a.to&&m.piece===a.piece||m.type==='move'&&a.type==='move'&&m.from===a.from&&m.to===a.to&&m.promote===a.promote)))return illegal();
    if(a.type==='declare')return {...s,result:win(s.players[s.turn],'ENTERING_KING')};
    const hands:Pair<string[]>=[[...s.hands[0]],[...s.hands[1]]];let board:Board;
    if(a.type==='drop'){board=dropBoard(s,a.piece,a.to);hands[s.turn].splice(hands[s.turn].indexOf(a.piece),1);}else{const captured=s.board[a.to];if(captured)hands[s.turn].push(base(captured.kind));board=afterMove(s.board,a);}
    return conclude(s,{...s,board,hands,turn:other(s.turn),ply:s.ply+1,last:a.type==='drop'?{to:a.to}:{from:a.from,to:a.to}},true);},
  rules:()=> 'Сёги 9×9, index=y*9+x, y снизу, сэнтэ (0) движется к y=8. K король, G золото, S серебро, N конь, L копьё, P пешка, R ладья, B слон; + означает превращение. ACTION move требует promote:boolean; в трёх дальних рядах превращение возможно, для фигуры без дальнейших ходов обязательно. Захваченные фигуры возвращаются в руку без превращения. ACTION drop: piece и to. Запрещены двойная пешка на вертикали, сброс на мёртвую клетку, мат сбросом пешки, оставление короля под шахом. Мат/нет ходов — победа соперника. Четырёхкратное повторение — ничья, непрерывный шах — поражение дающего шах. declare: входящий король, не менее 10 других фигур в лагере противника, не под шахом, 28/27 очков в лагере и руке (R/B=5, остальные=1). Лимит арены 320 полуходов — ничья.',
  events:(s,n)=>[{type:n.last?.from===undefined?'drop':'move',...n.last,check:checked(n.board,n.turn,true),...(n.ply===s.ply?{type:'declare'}:{})}]});
export const xiangqi=defineGame<Eastern,XiangqiAction,Record<string,never>>({id:'xiangqi',title:'Сянци · 9×10 (Arena)',sides:['Красные','Чёрные'],config:emptyConfig,
  action:z.strictObject({type:z.literal('move'),from:index(90),to:index(90)}),create:players=>initial(players,false),publicView,
  legal:s=>({choices:boardMoves(s,false).map(({from,to})=>({type:'move',from,to}))}),
  step(s,a):Eastern{if(!boardMoves(s,false).some(m=>m.from===a.from&&m.to===a.to))return illegal();return conclude(s,{...s,board:afterMove(s.board,a),turn:other(s.turn),ply:s.ply+1,last:{from:a.from,to:a.to}},false);},
  rules:()=> 'Сянци 9×10, index=y*9+x, y снизу; красные (0) движутся к y=9. K генерал, A советник, E слон (не пересекает реку и не прыгает), H конь (блокируется ногой), R колесница, C пушка (для взятия ровно один экран), P солдат (после реки также горизонтально). Генерал и советники остаются во дворце, генералы не могут смотреть друг на друга по пустой вертикали. Мат или пат — проигрыш. Трёхкратное повторение — ничья, непрерывный шах — поражение шахующей стороны. Arena: сложное судейство вечной погони WXF не используется; лимит 240 полуходов — ничья.',
  events:(_s,n)=>[{type:'move',...n.last,check:checked(n.board,n.turn,false)}]});
