import { other, type Seat } from '../../../../packages/core/src/game.js';
import { flips } from '../../../../packages/core/src/games/grid.js';
import { draughtsMoves, draughtsPositionKey } from '../../../../packages/core/src/games/draughts.js';
import type { AnalysisInput, Evaluation } from '../../../../packages/shared/src/evaluation.js';
import { MATE, SearchBudget, exhausted, positionalEstimate, type SearchResult } from './math.js';

type Cell = Seat | null;
const dirs = [[1,0],[0,1],[1,1],[1,-1]];
const inside = (x: number, y: number, w: number, h: number) => x >= 0 && x < w && y >= 0 && y < h;
const lines = (w: number,h: number,k: number) => Array.from({length: w*h}, (_, i) => i).flatMap(i =>
  dirs.flatMap(([dx,dy]) => inside(i%w+dx*(k-1), Math.floor(i/w)+dy*(k-1), w,h) ?
    [Array.from({length:k}, (_, d) => i + d*(dx+w*dy))] : []));
const ticLines = lines(3,3,3);
const bits = Array.from({ length:42 }, (_, i) => 1n << BigInt(i % 7 * 7 + Math.floor(i/7)));
const fourLines = lines(7,6,4).map(row => row.reduce((mask, i) => mask | bits[i], 0n));
const sign = (seat: Seat) => seat === 0 ? 1 : -1;
const solved = (winner: number): Evaluation => ({method:'solved', wins: [winner === 1 ? 100 : 0, winner === -1 ? 100 : 0], draw: winner === 0 ? 100 : 0});
function tic(board: Cell[], seat: Seat): Evaluation {
  const memo = new Map<string, number>();
  function search(turn: Seat): number {
    if (ticLines.some(row => row.every(i => board[i] === other(turn)))) return -1;
    if (ticLines.some(row => row.every(i => board[i] === turn))) return 1;
    const key = board.map(c => c ?? '.').join('') + turn;
    if (memo.has(key)) return memo.get(key)!;
    let best = -2;
    for (let i=0; i<board.length && best < 1; i++) {
      if (board[i] !== null) continue;
      board[i]=turn;
      best=Math.max(best,-search(other(turn)));
      board[i]=null;
    }
    best = best === -2 ? 0 : best;
    memo.set(key,best);
    return best;
  }
  return { ...solved(search(seat) * sign(seat)), nodes: memo.size };
}
function iterative(maxDepth: number, budget: SearchBudget, search: (depth: number) => number, baseline: number): SearchResult {
  let value=baseline, depth=0;
  for (let target=1; target<=maxDepth; target++) {
    try { value=search(target); depth=target; }
    catch (error) { if (error !== exhausted) throw error; break; }
    if (Math.abs(value)>MATE-100) break;
  }
  return { value, depth, nodes: budget.nodes };
}

const columns = [3,2,4,1,5,0,6];
function line4(mask: bigint) {
  for (const n of [1n, 6n, 7n, 8n]) {
    const pair=mask & (mask>>n);
    if (pair & (pair>>(2n*n))) return true;
  }
  return false;
}
const bitCount = (input: bigint) => {
  let n=0;
  while (input) { input &= input-1n; n++; }
  return n;
};
function connect(board: Cell[], seat: Seat): Evaluation {
  let white=0n, black=0n;
  const heights=Array<number>(7).fill(0);
  for (let i=0;i<42;i++) if (board[i] !== null) {
    if (board[i] === 0) white |= bits[i]; else black |= bits[i];
    heights[i%7]++;
  }
  const open=heights.reduce((s,h)=>s+6-h,0);
  const budget=new SearchBudget(11500,performance.now()+200);
  const previous=new Map<bigint, number>();
  function score(us: bigint, them: bigint) {
    let landing=0n;
    for (const col of columns) if (heights[col]<6) landing|=bits[col+7*heights[col]];
    let value=0;
    for (const line of fourLines) {
      const a=line&us, b=line&them;
      if (a && b || !a && !b) continue;
      const own=Boolean(a), count=bitCount(a|b);
      const weight=count===3 ? (landing&line ? 38 : 19) : count===2 ? 6 : 1;
      value+=(own ? 1 : -1)*weight;
    }
    for(let row=0;row<6;row++) value+=us & bits[3+7*row] ? 4 : them & bits[3+7*row] ? -4 : 0;
    return value;
  }
  function node(us: bigint, them: bigint, depth: number, a: number, b: number, ply: number): number {
    budget.tick();
    if (line4(them)) return -MATE+ply;
    if (ply===open) return 0;
    const choices=columns.filter(c=>heights[c]<6);
    if (choices.some(c=>line4(us|bits[c+7*heights[c]]))) return MATE-ply-1;
    const blocks=choices.filter(c=>line4(them|bits[c+7*heights[c]]));
    if (blocks.length>1) return -MATE+ply+2;
    if (depth===0 && !blocks.length) return score(us,them);
    const key=(us<<49n)|them;
    const first=previous.get(key);
    const ordered=blocks.length ? blocks : first===undefined ? choices : [first,...choices.filter(c=>c!==first)];
    let best=-Infinity;
    for (const col of ordered) {
      const bit=bits[col+7*heights[col]];
      heights[col]++;
      let value: number;
      try { value=-node(them,us|bit,Math.max(0,depth-1),-b,-a,ply+1); }
      finally { heights[col]--; }
      if (value>best) { best=value; previous.set(key,col); }
      a=Math.max(a,value);
      if (a>=b) break;
    }
    return best;
  }
  const [us,them]=seat===0 ? [white,black] : [black,white];
  const found=iterative(Math.min(open, 18),budget,d=>node(us,them,d,-Infinity,Infinity,0),score(us,them));
  if (found.depth>=open || Math.abs(found.value)>MATE-100) return {...solved(Math.sign(found.value)*sign(seat)), nodes: found.nodes, depth: found.depth};
  return positionalEstimate({...found,value:found.value*sign(seat)},46,0.16);
}

const corners=[0,7,56,63];
const cornerNeighbors=[[1,8,9],[6,14,15],[48,49,57],[54,55,62]];
function reversi(board: Cell[], seat: Seat): Evaluation {
  const budget=new SearchBudget(3300,performance.now()+200);
  const open=board.filter(c=>c===null).length;
  const choices=(cells:Cell[], turn:Seat)=>cells.flatMap((c,i)=>{
    if (c!==null) return [];
    const f=flips(cells,i,turn);
    return f.length ? [{i,f}] : [];
  });
  function score(cells:Cell[], ply:number, mobility:number) {
    let material=0, frontier=0, position=0, stable=0;
    for(let i=0;i<64;i++) {
      const c=cells[i];
      if(c===null) continue;
      material+=sign(c);
      const x=i%8,y=Math.floor(i/8);
      if(dirs.some(([dx,dy])=>[1,-1].some(d=>inside(x+d*dx,y+d*dy,8,8)&&cells[i+d*(dx+8*dy)]===null))) frontier+=sign(c);
    }
    corners.forEach((i,k)=>{
      const c=cells[i];
      if(c===null) cornerNeighbors[k].forEach(j=>{ const v=cells[j]; if(v!==null) position-=sign(v)*([9,14,49,54].includes(j) ? 15 : 8); });
      else {
        stable+=sign(c)*24;
        for(const step of [i%8===0?1:-1,i<8?8:-8]) for(let n=1;n<7&&cells[i+n*step]===c;n++) stable+=sign(c)*5;
      }
    });
    return material*((open-ply)<15 ? 3.5 : 0.2)+mobility*5-frontier*1.6+position+stable;
  }
  function node(cells:Cell[],turn:Seat,depth:number,a:number,b:number,ply:number, passed=false):number {
    budget.tick();
    const legal=choices(cells,turn);
    if(!legal.length) {
      if(!passed) return -node(cells,other(turn),depth,-b,-a,ply,true);
      const material=cells.reduce<number>((v,c)=>v+(c===null?0:sign(c)),0)*sign(turn);
      return material === 0 ? 0 : Math.sign(material)*(MATE-ply);
    }
    if(depth===0) return score(cells,ply,(legal.length-choices(cells,other(turn)).length)*sign(turn))*sign(turn);
    let best=-Infinity;
    for(const move of legal.sort((a,b)=>Number(corners.includes(b.i))-Number(corners.includes(a.i)) || a.f.length-b.f.length)) {
      const next=[...cells];
      for(const i of [move.i,...move.f]) next[i]=turn;
      best=Math.max(best,-node(next,other(turn),depth-1,-b,-a,ply+1));
      a=Math.max(a,best);
      if(a>=b) break;
    }
    return best;
  }
  const found=iterative(Math.max(1,Math.min(10,open)),budget,d=>node(board,seat,d,-Infinity,Infinity,0),score(board,0,0)*sign(seat));
  if (found.depth>=open || Math.abs(found.value)>MATE-100) return {...solved(Math.sign(found.value)*sign(seat)), nodes: found.nodes, depth: found.depth};
  return positionalEstimate({...found,value:found.value*sign(seat)},34,0.12);
}

type Piece = { seat: Seat; king: boolean };
function draughts(board: (Piece|null)[], seat: Seat, history: AnalysisInput['draughtsHistory']): Evaluation {
  const budget=new SearchBudget(5200,performance.now()+220);
  const visits = {...history?.repetitions};
  function score(cells:(Piece|null)[]) {
    let tally=0;
    const count=cells.filter(Boolean).length;
    for(let i=0;i<64;i++) {
      const p=cells[i];
      if(!p) continue;
      const x=i%8,y=Math.floor(i/8),advance=p.seat===0?y:7-y;
      const center=7-Math.abs(x-3.5)-Math.abs(y-3.5);
      tally+=sign(p.seat)*(p.king ? (count<9?275:310)+center*6 : 100+advance*4+center*4+(advance===0?9:0));
    }
    return tally;
  }
  function node(cells:(Piece|null)[],turn:Seat,depth:number,a:number,b:number,ply:number,quiet:number,extensions:number):number {
    budget.tick();
    const moves=draughtsMoves(cells,turn);
    if(!moves.length) return -MATE+ply;
    if(quiet>=80) return 0;
    if(depth===0 && (!moves[0].captured.length || extensions===0)) return score(cells)*sign(turn);
    let best=-Infinity;
    for (const move of moves.sort((a,b)=>b.captured.length-a.captured.length || Number(b.king)-Number(a.king))) {
      const next=[...cells], from=move.path[0], to=move.path.at(-1)!;
      next[from]=null;
      for(const i of move.captured) next[i]=null;
      next[to]={seat:turn,king:move.king};
      const key=draughtsPositionKey(next,other(turn));
      visits[key]=(visits[key]??0)+1;
      let value: number;
      try { value=visits[key]>=3 ? 0 : -node(next,other(turn),Math.max(0,depth-1),-b,-a,ply+1,
        move.captured.length || (move.king && !cells[from]?.king) ? 0 : quiet+1,depth>0?extensions:extensions-1); }
      finally { if(--visits[key]===0) delete visits[key]; }
      best=Math.max(best,value);
      a=Math.max(a,best);
      if(a>=b) break;
    }
    return best;
  }
  const found=iterative(9,budget,d=>node(board,seat,d,-Infinity,Infinity,0,history?.quiet??0,5),score(board)*sign(seat));
  if (Math.abs(found.value)>MATE-100) return {...solved(Math.sign(found.value)*sign(seat)), nodes: found.nodes, depth: found.depth};
  return positionalEstimate({...found,value:found.value*sign(seat)},111,0.29);
}
export function boardEstimate(input: AnalysisInput) {
  const seat=input.board.turn as Seat;
  if (input.game==='draughts') return draughts(input.board.board as (Piece|null)[],seat,input.draughtsHistory);
  const board = input.board.board as Cell[];
  return input.game==='tictactoe' ? tic([...board],seat) :
    input.game==='connect4' ? connect(board,seat) : reversi(board,seat);
}
