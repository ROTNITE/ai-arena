import { z } from 'zod';
import { defineGame, draw, emptyConfig, illegal, ongoing, other, win, type GameId, type GameState, type Pair, type Seat } from '../game.js';

type Cell = Seat | null;
const dirs = [[1,0],[0,1],[1,1],[1,-1]];
const range = (n: number) => Array.from({length:n},(_,i)=>i);
const point = (i:number,w:number) => [i%w,Math.floor(i/w)];
const at = (x:number,y:number,w:number) => x>=0&&y>=0&&x<w&&y<w ? y*w+x : -1;
const empty = (n:number) => Array<Cell>(n).fill(null);
const idx = (max:number) => z.number().int().min(0).max(max-1);
const placed = (max:number) => z.strictObject({type:z.literal('place'),index:idx(max)});
const neighbors = (i:number,w:number,hex=false) => { const [x,y]=point(i,w); return [[1,0],[-1,0],[0,1],[0,-1],...(hex?[[1,-1],[-1,1]]:[])].map(([dx,dy])=>at(x+dx,y+dy,w)).filter(n=>n>=0); };
function line(board:Cell[],w:number,seat:Seat,n:number) {
  return board.some((v,i)=>v===seat&&dirs.some(([dx,dy])=>{const [x,y]=point(i,w);return range(n).every(k=>board[at(x+k*dx,y+k*dy,w)]===seat);}));
}
function connected(board:Cell[],w:number,seat:Seat) {
  const seen=new Set<number>(); const queue=range(w).map(i=>seat===0?i:i*w).filter(i=>board[i]===seat);
  for(const i of queue) seen.add(i);
  for(let k=0;k<queue.length;k++){const i=queue[k];if(seat===0?Math.floor(i/w)===w-1:i%w===w-1)return true;for(const n of neighbors(i,w,true))if(board[n]===seat&&!seen.has(n)){seen.add(n);queue.push(n);}}
  return false;
}
interface Grid extends GameState {board:Cell[];last?:number}
function placementGame(id:GameId,title:string,w:number,hex=false) {
  return defineGame({id,title,sides:['Чёрные','Белые'],config:emptyConfig,action:placed(w*w),
    create:(players):Grid=>({players,turn:0,result:ongoing,board:empty(w*w)}),
    publicView:s=>({board:[...s.board],width:w,height:w,turn:s.turn,last:s.last}),
    legal:s=>({choices:s.board.flatMap((v,index)=>v===null?[{type:'place',index}]:[])}),
    step(s,a){if(s.board[a.index]!==null)return illegal();const board=[...s.board];board[a.index]=s.turn;
      return {...s,board,last:a.index,turn:other(s.turn),result:(hex?connected(board,w,s.turn):line(board,w,s.turn,5))?win(s.players[s.turn],hex?'CONNECTION':'LINE'):board.includes(null)?ongoing:draw('FULL_BOARD')};},
    rules:()=>`Поле ${w}×${w}, index=y*${w}+x, координаты с нуля, y снизу. Ставь камень в пустую клетку. ${hex?'Чёрные соединяют нижний и верхний края, белые — левый и правый; шесть соседей: (±1,0),(0,±1),(1,-1),(-1,1). Без правила обмена.':'Пять или больше подряд по горизонтали, вертикали или диагонали — победа (свободное гомоку).'} `,
    events:(_s,n)=>[{type:'place',index:n.last}]});
}
export const gomoku=placementGame('gomoku','Гомоку',15);
export const hex=placementGame('hex','Гекс · 11×11',11,true);

interface Ultimate extends Grid { won:(Seat|'draw'|null)[];forced:number|null }
const sub = (board:Cell[],b:number) => range(9).map(i=>board[b*9+i]);
export const ultimate=defineGame({id:'ultimate',title:'Ultimate Tic-Tac-Toe',sides:['X','O'],config:emptyConfig,action:placed(81),
  create:(players):Ultimate=>({players,turn:0,result:ongoing,board:empty(81),won:Array(9).fill(null),forced:null}),
  publicView:s=>({board:[...s.board],width:9,height:9,won:[...s.won],forced:s.forced,last:s.last,turn:s.turn}),
  legal:s=>({choices:s.board.flatMap((v,index)=>v===null&&s.won[Math.floor(index/9)]===null&&(s.forced===null||s.forced===Math.floor(index/9))?[{type:'place',index}]:[])}),
  step(s,a){const b=Math.floor(a.index/9),c=a.index%9;if(s.board[a.index]!==null||s.won[b]!==null||(s.forced!==null&&s.forced!==b))return illegal();
    const board=[...s.board];board[a.index]=s.turn;const won=[...s.won],small=sub(board,b);if(line(small,3,s.turn,3))won[b]=s.turn;else if(!small.includes(null))won[b]='draw';
    return {...s,board,won,forced:won[c]===null?c:null,last:a.index,turn:other(s.turn),result:line(won.map(v=>v==='draw'?null:v),3,s.turn,3)?win(s.players[s.turn],'LINE'):won.includes(null)?ongoing:draw('FULL_BOARD')};},
  rules:()=> 'Девять локальных полей 3×3. index=9*номер поля+номер клетки, оба номера 0..8, снизу слева направо. Ход в клетку c направляет соперника в поле c; если оно закрыто, разрешено любое открытое. Три в ряд закрывают локальное поле, три выигранных поля в ряд выигрывают матч. Заполненное локальное поле без линии закрывается ничьей.',events:(_s,n)=>[{type:'place',index:n.last}]});

interface Pentago extends Grid {rotation?:{quadrant:number;direction:number}}
const pentAction=z.strictObject({type:z.literal('place'),index:idx(36),quadrant:idx(4),direction:z.union([z.literal(-1),z.literal(1)])});
export const pentago=defineGame({id:'pentago',title:'Пентаго',sides:['Чёрные','Белые'],config:emptyConfig,action:pentAction,
  create:(players):Pentago=>({players,turn:0,result:ongoing,board:empty(36)}),publicView:s=>({board:[...s.board],width:6,height:6,turn:s.turn,last:s.last,rotation:s.rotation}),
  legal:s=>({choices:s.board.flatMap((v,index)=>v===null?range(4).flatMap(quadrant=>[-1,1].map(direction=>({type:'place',index,quadrant,direction}))):[])}),
  step(s,a){if(s.board[a.index]!==null)return illegal();const board=[...s.board];board[a.index]=s.turn;const qx=a.quadrant%2*3,qy=Math.floor(a.quadrant/2)*3;
    if(line(board,6,s.turn,5))return {...s,board,last:a.index,rotation:undefined,turn:other(s.turn),result:win(s.players[s.turn],'LINE')};
    const before=[...board];for(const x of range(3))for(const y of range(3)){const [nx,ny]=a.direction===1?[y,2-x]:[2-y,x];board[(qy+ny)*6+qx+nx]=before[(qy+y)*6+qx+x];}
    const aWin=line(board,6,0,5),bWin=line(board,6,1,5);const [px,py]=point(a.index,6);const lx=px-qx,ly=py-qy;const [nx,ny]=a.direction===1?[ly,2-lx]:[2-ly,lx];const last=lx>=0&&lx<3&&ly>=0&&ly<3?(qy+ny)*6+qx+nx:a.index;return {...s,board,last,rotation:{quadrant:a.quadrant,direction:a.direction},turn:other(s.turn),result:aWin&&bWin?draw('DOUBLE_LINE'):aWin||bWin?win(s.players[aWin?0:1],'LINE'):board.includes(null)?ongoing:draw('FULL_BOARD')};},
  rules:()=> 'Поле 6×6. index=y*6+x, снизу слева, quadrant=0 нижний левый, 1 нижний правый, 2 верхний левый, 3 верхний правый. Поставь камень, затем поверни квадрат 3×3 на 90° (direction=1 по часовой, -1 против). Если пять в ряд уже после постановки, поворот не выполняется. После поворота две линии разных цветов — ничья.',events:(_s,n)=>[{type:'place',index:n.last,rotation:n.rotation}]});

interface Nim extends GameState {heaps:number[];last?:{heap:number;count:number}}
export const nim=defineGame({id:'nim',title:'Ним',sides:['Первый','Второй'],config:emptyConfig,action:z.strictObject({type:z.literal('take'),heap:idx(5),count:z.number().int().min(1).max(9)}),
  create:(players):Nim=>({players,turn:0,result:ongoing,heaps:[1,3,5,7,9]}),publicView:s=>({heaps:[...s.heaps],last:s.last,turn:s.turn}),
  legal:s=>({choices:s.heaps.flatMap((n,heap)=>range(n).map(i=>({type:'take',heap,count:i+1})))}),
  step(s,a){if(s.heaps[a.heap]<a.count)return illegal();const heaps=[...s.heaps];heaps[a.heap]-=a.count;return {...s,heaps,last:{heap:a.heap,count:a.count},turn:other(s.turn),result:heaps.some(Boolean)?ongoing:win(s.players[s.turn],'LAST_TOKEN')};},
  rules:()=> 'Кучи [1,3,5,7,9]. За ход убери count предметов из одной кучи heap (0–4). Забравший последний предмет побеждает.',events:(_s,n)=>[{type:'take',...n.last}]});

interface Kalah extends GameState {pits:number[];last?:number;plies:number}
export const kalah=defineGame({id:'kalah',title:'Калах',sides:['Юг','Север'],config:emptyConfig,action:z.strictObject({type:z.literal('sow'),pit:idx(14)}),
  create:(players):Kalah=>({players,turn:0,result:ongoing,pits:[4,4,4,4,4,4,0,4,4,4,4,4,4,0],plies:0}),publicView:s=>({pits:[...s.pits],last:s.last,turn:s.turn}),
  legal:s=>({choices:range(6).map(i=>i+s.turn*7).filter(i=>s.pits[i]>0).map(pit=>({type:'sow',pit}))}),
  step(s,a){const base=s.turn*7,store=base+6,enemy=other(s.turn)*7+6;if(a.pit<base||a.pit>=store||!s.pits[a.pit])return illegal();const pits=[...s.pits];let count=pits[a.pit],i=a.pit;pits[i]=0;
    while(count){i=(i+1)%14;if(i===enemy)continue;pits[i]++;count--;}
    if(i>=base&&i<store&&pits[i]===1&&pits[12-i]>0){pits[store]+=1+pits[12-i];pits[i]=pits[12-i]=0;}
    let result=ongoing as GameState['result'];if([0,7].some(b=>pits.slice(b,b+6).every(n=>!n))){for(const b of [0,7])for(let j=b;j<b+6;j++){pits[b+6]+=pits[j];pits[j]=0;}result=pits[6]===pits[13]?draw('EQUAL_SCORE'):win(s.players[pits[6]>pits[13]?0:1],'SCORE');}
    if(result.status==='ongoing'&&s.plies>=499)result=draw('MOVE_LIMIT');return {...s,pits,last:a.pit,plies:s.plies+1,turn:i===store?s.turn:other(s.turn),result};},
  rules:()=> 'Лунки 0–5 юг, 7–12 север; накопители 6 и 13. Возьми все камни своей непустой лунки и разложи по возрастанию индекса по кругу, пропуская чужой накопитель. Последний камень в своём накопителе — ещё ход. В своей пустой лунке при непустой противоположной (12-i) — захват обоих. При пустой стороне остаток забирает его владелец; больше камней выигрывает. Лимит арены 500 ходов.',events:(_s,n)=>[{type:'sow',pit:n.last}]});

interface Quarto extends GameState {board:(number|null)[];pending:number|null;last?:number;phase:'choose'|'place'}
const qAction=z.discriminatedUnion('type',[z.strictObject({type:z.literal('choose'),piece:idx(16)}),placed(16)]);
function quartoWin(board:(number|null)[]) {return range(16).some(i=>dirs.some(([dx,dy])=>{const [x,y]=point(i,4),row=range(4).map(k=>board[at(x+k*dx,y+k*dy,4)]);return row.every(v=>typeof v==='number')&&range(4).some(bit=>row.every(v=>(v!&(1<<bit))===(row[0]!&(1<<bit))));}));}
export const quarto=defineGame({id:'quarto',title:'Кварто',sides:['Первый','Второй'],config:emptyConfig,action:qAction,
  create:(players):Quarto=>({players,turn:0,result:ongoing,board:Array(16).fill(null),pending:null,phase:'choose'}),publicView:s=>({board:[...s.board],width:4,height:4,pending:s.pending,phase:s.phase,last:s.last,turn:s.turn,available:range(16).filter(i=>!s.board.includes(i)&&i!==s.pending)}),
  legal:s=>({choices:s.phase==='choose'?range(16).filter(piece=>!s.board.includes(piece)).map(piece=>({type:'choose',piece})):s.board.flatMap((v,index)=>v===null?[{type:'place',index}]:[])}),
  step(s,a): Quarto {if(a.type==='choose'){if(s.phase!=='choose'||s.board.includes(a.piece))return illegal();return {...s,pending:a.piece,phase:'place',turn:other(s.turn)};}if(s.phase!=='place'||s.pending===null||s.board[a.index]!==null)return illegal();const board=[...s.board];board[a.index]=s.pending;return {...s,board,last:a.index,pending:null,phase:'choose',result:quartoWin(board)?win(s.players[s.turn],'QUARTO'):board.includes(null)?ongoing:draw('FULL_BOARD')};},
  rules:()=> '16 уникальных фигур 0–15; четыре двоичных признака: бит 0 цвет, 1 форма, 2 высота, 3 отверстие. Выбери неиспользованную фигуру для соперника (choose). Он ставит её в пустую клетку index=y*4+x (place), затем сам выбирает фигуру для тебя. Любая линия из четырёх фигур с хотя бы одним общим признаком автоматически выигрывает (арена не требует выкрика).',events:(s,n)=>s.phase==='choose'?[{type:'choose',piece:n.pending}]:[{type:'place',index:n.last}]});

interface Boxes extends GameState {edges:(Seat|null)[];boxes:(Seat|null)[];last?:number}
const bw=4, bh=4, hEdges=bw*(bh+1), edgeCount=hEdges+(bw+1)*bh;
const boxEdges=(i:number)=>{const x=i%bw,y=Math.floor(i/bw);return [y*bw+x,(y+1)*bw+x,hEdges+y*(bw+1)+x,hEdges+y*(bw+1)+x+1];};
export const boxes=defineGame({id:'boxes',title:'Dots and Boxes',sides:['Первый','Второй'],config:emptyConfig,action:z.strictObject({type:z.literal('edge'),index:idx(edgeCount)}),
  create:(players):Boxes=>({players,turn:0,result:ongoing,edges:empty(edgeCount),boxes:empty(bw*bh)}),publicView:s=>({edges:[...s.edges],boxes:[...s.boxes],width:bw,height:bh,turn:s.turn,last:s.last}),
  legal:s=>({choices:s.edges.flatMap((v,index)=>v===null?[{type:'edge',index}]:[])}),
  step(s,a){if(s.edges[a.index]!==null)return illegal();const edges=[...s.edges],boxes=[...s.boxes];edges[a.index]=s.turn;let gained=0;for(const i of range(boxes.length))if(boxes[i]===null&&boxEdges(i).every(e=>edges[e]!==null)){boxes[i]=s.turn;gained++;}const score=boxes.filter(v=>v===0).length;return {...s,edges,boxes,last:a.index,turn:gained?s.turn:other(s.turn),result:edges.includes(null)?ongoing:score===8?draw('EQUAL_SCORE'):win(s.players[score>8?0:1],'SCORE')};},
  rules:()=> 'Сетка 5×5 точек (4×4 квадратов). Горизонтальные рёбра 0–19: y*4+x, вертикальные 20–39: 20+y*5+x. y снизу. Добавь одно свободное ребро. Замкнутые этим ходом квадраты твои, и ход повторяется. Когда рёбра закончились, больше квадратов выигрывает.',events:(_s,n)=>[{type:'edge',index:n.last}]});

interface Go extends Grid {history:string[];passes:number;captures:Pair<number>;score?:Pair<number>}
const goSize=9;
const keyOf=(board:Cell[])=>board.map(v=>v===null?'.':v).join('');
function group(board:Cell[],index:number){const cells=new Set([index]),queue=[index],liberties=new Set<number>();for(let k=0;k<queue.length;k++)for(const n of neighbors(queue[k],goSize)){if(board[n]===null)liberties.add(n);else if(board[n]===board[index]&&!cells.has(n)){cells.add(n);queue.push(n);}}return {cells,liberties};}
function goMove(s:Go,index:number){if(s.board[index]!==null)return null;const board=[...s.board];board[index]=s.turn;let captured=0;for(const n of neighbors(index,goSize)){if(board[n]!==other(s.turn))continue;const g=group(board,n);if(!g.liberties.size)for(const c of g.cells){board[c]=null;captured++;}}
  if(!group(board,index).liberties.size||s.history.includes(keyOf(board)))return null;return {board,captured};}
function goScore(board:Cell[]):Pair<number>{const scores:Pair<number>=[board.filter(v=>v===0).length,board.filter(v=>v===1).length+7.5];const visited=new Set<number>();for(const i of range(board.length)){if(board[i]!==null||visited.has(i))continue;const queue=[i],border=new Set<Seat>();visited.add(i);for(let k=0;k<queue.length;k++)for(const n of neighbors(queue[k],goSize)){const v=board[n];if(v!==null)border.add(v);else if(!visited.has(n)){visited.add(n);queue.push(n);}}if(border.size===1)scores[[...border][0]]+=queue.length;}return scores;}
export const go=defineGame({id:'go',title:'Го · 9×9 (Arena)',sides:['Чёрные','Белые'],config:emptyConfig,action:z.discriminatedUnion('type',[placed(81),z.strictObject({type:z.literal('pass')})]),
  create:(players):Go=>({players,turn:0,result:ongoing,board:empty(81),history:[keyOf(empty(81))],passes:0,captures:[0,0]}),publicView:s=>({board:[...s.board],width:9,height:9,turn:s.turn,last:s.last,passes:s.passes,captures:[...s.captures],score:s.score}),
  legal:s=>({choices:[...range(81).filter(i=>goMove(s,i)).map(index=>({type:'place',index})),{type:'pass'}]}),
  step(s,a){if(a.type==='pass'){const passes=s.passes+1,score=passes===2?goScore(s.board):undefined;return {...s,last:undefined,passes,score,turn:other(s.turn),result:score?score[0]===score[1]?draw('EQUAL_SCORE'):win(s.players[score[0]>score[1]?0:1],'SCORE'):ongoing};}
    const m=goMove(s,a.index);if(!m)return illegal();const captures:Pair<number>=[...s.captures];captures[s.turn]+=m.captured;return {...s,board:m.board,captures,history:[...s.history,keyOf(m.board)],passes:0,last:a.index,turn:other(s.turn)};},
  rules:()=> 'Го 9×9, index=y*9+x, снизу слева. Поставь камень или пасуй. Соседство ортогональное; группы без свободных соседних пересечений снимаются. Самоубийство и повтор любой прошлой позиции запрещены (позиционное суперко). Два паса завершают игру. Подсчёт площади по оставшимся камням и пустым областям, окружённым одним цветом; белым +7.5. Мёртвые камни нужно снять до пасов; отдельной фазы согласования нет (вариант Arena).',events:(_s,n)=>[n.last===undefined?{type:'pass'}:{type:'place',index:n.last}]});

interface Quoridor extends GameState {pawns:Pair<number>;walls:{index:number;direction:'h'|'v';seat:Seat}[];remaining:Pair<number>;last?:unknown;plies:number}
type Wall={index:number;direction:'h'|'v'};
const wallAction=z.strictObject({type:z.literal('wall'),index:idx(64),direction:z.enum(['h','v'])});
const pawnAction=z.strictObject({type:z.literal('move'),index:idx(81)});
function wallEdges(w:Wall){const x=w.index%8,y=Math.floor(w.index/8),i=y*9+x;return w.direction==='h'?[[i,i+9],[i+1,i+10]]:[[i,i+1],[i+9,i+10]];}
function blocked(walls:Wall[],a:number,b:number){return walls.some(w=>wallEdges(w).some(([x,y])=>x===a&&y===b||x===b&&y===a));}
function pathExists(pawn:number,seat:Seat,walls:Wall[]){const queue=[pawn],seen=new Set(queue);for(let k=0;k<queue.length;k++){const a=queue[k];if(Math.floor(a/9)===(seat===0?8:0))return true;for(const b of neighbors(a,9))if(!seen.has(b)&&!blocked(walls,a,b)){seen.add(b);queue.push(b);}}return false;}
function pawnMoves(s:Quoridor){const a=s.pawns[s.turn],b=s.pawns[other(s.turn)],moves=new Set<number>();for(const n of neighbors(a,9)){if(blocked(s.walls,a,n))continue;if(n!==b){moves.add(n);continue;}const [ax,ay]=point(a,9),[bx,by]=point(b,9),jump=at(2*bx-ax,2*by-ay,9);if(jump>=0&&!blocked(s.walls,b,jump))moves.add(jump);else for(const j of neighbors(b,9))if(j!==a&&!blocked(s.walls,b,j))moves.add(j);}return [...moves];}
function wallAllowed(s:Quoridor,w:Wall){if(!s.remaining[s.turn]||s.walls.some(old=>old.index===w.index||wallEdges(old).some(([a,b])=>wallEdges(w).some(([c,d])=>a===c&&b===d))))return false;const all=[...s.walls,w];return pathExists(s.pawns[0],0,all)&&pathExists(s.pawns[1],1,all);}
export const quoridor=defineGame({id:'quoridor',title:'Кворидор',sides:['Юг','Север'],config:emptyConfig,action:z.discriminatedUnion('type',[pawnAction,wallAction]),
  create:(players):Quoridor=>({players,turn:0,result:ongoing,pawns:[4,76],walls:[],remaining:[10,10],plies:0}),publicView:s=>({width:9,height:9,pawns:[...s.pawns],walls:s.walls.map(w=>({...w})),remaining:[...s.remaining],turn:s.turn,last:s.last}),
  legal:s=>({choices:[...pawnMoves(s).map(index=>({type:'move',index})),...range(64).flatMap(index=>(['h','v'] as const).filter(direction=>wallAllowed(s,{index,direction})).map(direction=>({type:'wall',index,direction})))]}),
  step(s,a){const pawns:Pair<number>=[...s.pawns],remaining:Pair<number>=[...s.remaining],walls=[...s.walls];if(a.type==='move'){if(!pawnMoves(s).includes(a.index))return illegal();pawns[s.turn]=a.index;}else {if(!wallAllowed(s,a))return illegal();walls.push({index:a.index,direction:a.direction,seat:s.turn});remaining[s.turn]--;}
    return {...s,pawns,remaining,walls,last:a,plies:s.plies+1,turn:other(s.turn),result:Math.floor(pawns[s.turn]/9)===(s.turn===0?8:0)?win(s.players[s.turn],'GOAL'):s.plies>=499?draw('MOVE_LIMIT'):ongoing};},
  rules:()=> 'Поле 9×9, index=y*9+x. Юг идёт к y=8, Север к y=0. Ортогональный шаг, прыжок через соседнего соперника, если за ним блокировка — обход по диагонали. Или поставь стену длиной два ребра: index=y*8+x (0..63), h горизонтальная, v вертикальная. Стены не пересекаются, не перекрываются и не могут закрыть путь к цели ни одному игроку. По 10 стен. Лимит 500 ходов.',events:(_s,n)=>[n.last]});

interface Amazons extends GameState {board:(Seat|'arrow'|null)[];last?:{from:number;to:number;arrow:number}}
const amazonAction=z.strictObject({type:z.literal('move'),from:idx(100),to:idx(100),arrow:idx(100)});
function rays(board:Amazons['board'],from:number){const [x,y]=point(from,10),out:number[]=[];for(const [dx,dy] of [...dirs,...dirs.map(([a,b])=>[-a,-b])])for(let k=1;k<10;k++){const i=at(x+dx*k,y+dy*k,10);if(i<0||board[i]!==null)break;out.push(i);}return out;}
function amazonChoices(s:Amazons){return s.board.flatMap((v,from)=>v===s.turn?rays(s.board,from).flatMap(to=>{const b=[...s.board];b[from]=null;b[to]=s.turn;return rays(b,to).map(arrow=>({type:'move',from,to,arrow}));}):[]);}
export const amazons=defineGame({id:'amazons',title:'Амазонки',sides:['Белые','Чёрные'],config:emptyConfig,action:amazonAction,
  create:(players):Amazons=>{const board:Amazons['board']=Array(100).fill(null);for(const i of [3,6,30,39])board[i]=0;for(const i of [60,69,93,96])board[i]=1;return {players,turn:0,result:ongoing,board};},publicView:s=>({board:[...s.board],width:10,height:10,turn:s.turn,last:s.last?.to,arrow:s.last?.arrow}),
  legal:s=>{const choices=amazonChoices(s);if(choices.length<=200)return {choices};const moves:Record<string,Record<string,number[]>>={};for(const a of choices){const destinations=moves[a.from]??={};(destinations[a.to]??=[]).push(a.arrow);}return {bounds:{movesByFromAndTo:moves}};},
  step(s,a){if(s.board[a.from]!==s.turn||!rays(s.board,a.from).includes(a.to))return illegal();const board=[...s.board];board[a.from]=null;board[a.to]=s.turn;if(!rays(board,a.to).includes(a.arrow))return illegal();board[a.arrow]='arrow';const turn=other(s.turn),can=board.some((v,i)=>v===turn&&rays(board,i).length>0);return {...s,board,turn,last:a,result:can?ongoing:win(s.players[s.turn],'IMMOBILIZED')};},
  rules:()=> 'Поле 10×10, index=y*10+x. Передвинь свою амазонку как шахматного ферзя на пустую клетку, затем выпусти стрелу из новой клетки как ферзь. Стрела навсегда блокирует клетку, перепрыгивать нельзя. При большом числе ходов LEGAL_ACTIONS содержит movesByFromAndTo: ключи — from, затем to, значения — разрешённые arrow. Кто не может ходить, проигрывает.',events:(_s,n)=>[{type:'move',...n.last}]});
