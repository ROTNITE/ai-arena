import type { GameId } from '../../../../packages/core/src/game.js';
import type { BoardInput } from './human-actions.js';
type Target={key:string;x:number;y:number;w:number;h:number};
const range=(n:number)=>Array.from({length:n},(_,i)=>i);
const around=(key:string,x:number,y:number,w:number,h=w):Target=>({key,x:x-w/2,y:y-h/2,w,h});
export function svgTargets(game:GameId,state:Record<string,unknown>):Target[] {
  if(game==='hex') {
    const w=Number(state.width)||11,r=17,dx=Math.sqrt(3)*r,dy=1.5*r;
    return range(w*w).map(i=>around(String(i),50+(i%w)*dx+Math.floor(i/w)*dx/2+18,120+(w-1-Math.floor(i/w))*dy+20,26,26));
  }
  if(game==='boxes')return range(40).map(i=>{const h=i<20,j=h?i:i-20,x=82+(j%(h?4:5))*99,y=480-Math.floor(j/(h?4:5))*99;return around('edge:'+i,x+(h?49.5:0),y-(h?0:49.5),h?79:22,h?22:79);});
  if(game==='quiz')return range(4).map(i=>around('answer:'+i,280,272+i*62,464,53));
  if(game==='nim')return range(5).map(i=>around('heap:'+i,280,111+i*90,464,74));
  if(game==='kalah')return range(14).filter(i=>i!==6&&i!==13).map(i=>around('pit:'+i,120+(i<6?i:12-i)*64,i<6?347:213,54,90));
  if(game==='shogi'||game==='xiangqi') {
    const shogi=game==='shogi',h=shogi?9:10,cell=shogi?45:42,x0=shogi?100:112,y0=shogi?110:104;
    return range(h*9).map(i=>around(String(i),x0+i%9*cell,y0+(h-1-Math.floor(i/9))*cell,cell-2));
  }
  if(game==='tak'||game==='blokus'||game==='stratego') {
    const [w,cell,ox,oy]=game==='tak'?[5,85,67,92]:game==='blokus'?[14,31,63,93]:[10,44,60,87];
    return range(w*w).map(i=>around(String(i),ox+(i%w+.5)*cell,oy+(w-Math.floor(i/w)-.5)*cell,cell-2));
  }
  if(!['go','gomoku','ultimate','pentago','quarto','quoridor','amazons'].includes(game))return [];
  const w=Number(state.width)||9,cell=460/w;
  const squares=range(w*w).map(i=>{
    const b=Math.floor(i/9),c=i%9,x=game==='ultimate'?(b%3)*3+c%3:i%w,y=game==='ultimate'?Math.floor(b/3)*3+Math.floor(c/3):Math.floor(i/w);
    return around(String(i),50+(x+.5)*cell,520-(y+.5)*cell,game==='quoridor'?cell*.68:cell-2);
  });
  if(game==='quoridor')for(let i=0;i<64;i++){
    const x=50+(i%8+1)*cell,y=520-(Math.floor(i/8)+1)*cell;
    squares.push(around('wall:'+i+':h',x-cell*.20,y,cell*.42,13),around('wall:'+i+':v',x,y-cell*.20,13,cell*.42));
  }
  return squares;
}
export function HumanSvgTargets({game,state,input}:{game:GameId;state:Record<string,unknown>;input?:BoardInput}) {
  if(!input)return null;
  return <g aria-label="Доступные действия">{svgTargets(game,state).filter(t=>input.targets.has(t.key)||input.selected.includes(t.key)).map(t=>{
    const active=input.selected.includes(t.key),clickable=input.targets.has(t.key);
    return <rect key={t.key} className="human-svg-hit" x={t.x} y={t.y} width={t.w} height={t.h} rx={3}
      fill={active?'#eecb723e':'#64e7c91d'} stroke={active?'#ffcd68':'#51e2c4'} strokeWidth={active?3:1.6}
      role={clickable?'button':undefined} tabIndex={clickable?0:undefined} aria-label={'Действие '+t.key} aria-pressed={active}
      pointerEvents={clickable?'all':'none'} onClick={()=>clickable&&input.onCell(t.key)} onKeyDown={e=>{if(clickable&&(e.key==='Enter'||e.key===' ')){e.preventDefault();input.onCell(t.key);}}}/>;
  })}</g>;
}
