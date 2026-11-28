import { expect, test } from 'vitest';
import { games } from '../../packages/core/src/registry.js';
import { ongoing, type GameState, type Seat, type Pair } from '../../packages/core/src/game.js';

type Game = 'shogi'|'xiangqi'|'tak'|'blokus'|'stratego';
const make=(id:Game)=>games[id].createInitialState({playerIds:['A','B'],seed:'next-qa',config:{}});
const step=(id:Game,s:GameState,a:unknown)=>games[id].applyAction(s,s.players[s.turn],a);
const view=(id:Game,s:GameState)=>games[id].getPublicState(s);
const legal=(id:Game,s:GameState)=>games[id].getLegalActions(s,s.players[s.turn]);
const move=(from:number,to:number,promote=false)=>({type:'move',from,to,promote});
const xm=(from:number,to:number)=>({type:'move',from,to});
const flat=(index:number,kind='flat')=>({type:'place',index,kind});
const spread=(from:number,direction:string,drops:number[])=>({type:'spread',from,direction,drops});
const place=(piece:number,orientation:number,index:number)=>({type:'place',piece,orientation,index});
type East=GameState&{board:({seat:Seat;kind:string}|null)[];hands:Pair<string[]>;history:unknown[];ply:number};
const east=(id:'shogi'|'xiangqi',pieces:[number,Seat,string][],hands:Pair<string[]>=[[],[]]):East=>{
  const s=make(id) as East; s.board.fill(null);for(const [i,seat,kind] of pieces)s.board[i]={seat,kind};s.hands=hands;return s;
};

test('shogi initial army and legal moves',()=>{
  const s=make('shogi');expect((view('shogi',s).board as unknown[]).filter(Boolean).length).toBe(40);
  expect(legal('shogi',s).choices?.length).toBe(30);
  expect(()=>step('shogi',s,move(18,27,true))).toThrow();
  expect(step('shogi',s,move(18,27)).turn).toBe(1);
});
test('shogi capture demotes and moves into hand',()=>{
  const s=east('shogi',[[4,0,'K'],[76,1,'K'],[20,0,'R'],[29,1,'+P']]);
  const n=step('shogi',s,move(20,29));expect(view('shogi',n).hands).toEqual([['P'],[]]);expect(view('shogi',s).hands).toEqual([[],[]]);
});
test('shogi promotion is forced on dead rank, optional earlier',()=>{
  const s=east('shogi',[[4,0,'K'],[76,1,'K'],[65,0,'P']]);
  expect(()=>step('shogi',s,move(65,74))).toThrow();expect((view('shogi',step('shogi',s,move(65,74,true))).board as unknown[])[74]).toEqual({seat:0,kind:'+P'});
});
test('shogi nifu, dead drop and illegal self-check',()=>{
  const s=east('shogi',[[4,0,'K'],[76,1,'K'],[18,0,'P']], [['P','N'],[]]);
  expect(()=>step('shogi',s,{type:'drop',piece:'P',to:27})).toThrow();
  expect(()=>step('shogi',s,{type:'drop',piece:'N',to:70})).toThrow();
  expect(step('shogi',s,{type:'drop',piece:'P',to:28}).turn).toBe(1);
  const checked=east('shogi',[[4,0,'K'],[76,1,'K'],[40,1,'R'],[22,0,'G']]);
  expect(()=>step('shogi',checked,move(22,23))).toThrow();
});
test('shogi rejects immediate mate by pawn drop',()=>{
  const s=east('shogi',[[0,0,'K'],[76,1,'K'],[58,0,'G'],[66,0,'R'],[68,0,'R']], [['P'],[]]);
  // Rooks cover adjacent files; gold defends pawn on 67.
  expect(()=>step('shogi',s,{type:'drop',piece:'P',to:67})).toThrow();
});
test('xiangqi initial board, horse leg and cannon screen',()=>{
  const s=make('xiangqi');expect((view('xiangqi',s).board as unknown[]).filter(Boolean).length).toBe(32);
  expect(legal('xiangqi',s).choices?.length).toBe(44);
  const b=east('xiangqi',[[4,0,'K'],[85,1,'K'],[40,0,'P'],[19,0,'H'],[28,0,'P'],[20,0,'C'],[38,0,'P'],[56,1,'R']]);
  expect(()=>step('xiangqi',b,xm(19,36))).toThrow();expect(step('xiangqi',b,xm(20,56)).turn).toBe(1);
  expect(()=>step('xiangqi',b,xm(20,47))).toThrow();
});
test('xiangqi elephants cannot cross river and generals may not face each other',()=>{
  const s=east('xiangqi',[[4,0,'K'],[85,1,'K'],[40,0,'R'],[38,0,'E']]);
  expect(()=>step('xiangqi',s,xm(38,58))).toThrow();expect(()=>step('xiangqi',s,xm(40,41))).toThrow();
});
test('tak opening uses opponent stone, and no opening wall',()=>{
  const s=make('tak');expect(()=>step('tak',s,flat(0,'wall'))).toThrow();
  const n=step('tak',s,flat(0));expect((view('tak',n).board as unknown[][])[0]).toEqual([{seat:1,kind:'flat'}]);expect(view('tak',n).reserve).toEqual([21,20]);
});
test('tak capstone flattens wall; flat cannot; road wins',()=>{
  let s=make('tak');for(const a of [flat(20),flat(0),flat(1,'cap'),flat(2,'wall')])s=step('tak',s,a);
  expect(()=>step('tak',s,spread(0,'E',[1]))).toThrow();
  s=step('tak',s,spread(1,'E',[1]));expect((view('tak',s).board as unknown[][])[2]).toEqual([{seat:1,kind:'flat'},{seat:0,kind:'cap'}]);
  let road=make('tak');for(const a of [flat(20),flat(0),flat(1),flat(21,'wall'),flat(2),flat(22,'wall'),flat(3),flat(23,'wall'),flat(4)])road=step('tak',road,a);
  expect(road.result).toEqual({status:'win',winnerId:'A',reasonCode:'ROAD'});
});
test('blokus enumerates 21 free shapes and 89 squares; starts and diagonal touch',()=>{
  const s=make('blokus');const catalog=legal('blokus',s).bounds?.orientations as {piece:number;orientations:number[][][]}[];
  expect(catalog.length).toBe(21);expect(catalog.reduce((n,p)=>n+p.orientations[0].length,0)).toBe(89);
  expect(()=>step('blokus',s,place(0,0,0))).toThrow();expect(()=>step('blokus',s,{type:'pass'})).toThrow();
  let n=step('blokus',s,place(0,0,60));n=step('blokus',n,place(0,0,135));
  expect(()=>step('blokus',n,place(1,0,60))).toThrow();expect(()=>step('blokus',n,place(1,0,61))).toThrow();
  const a=legal('blokus',n).choices?.[0];expect(a===undefined).toBe(false);expect(step('blokus',n,a).turn).toBe(1);
});
const inventory=[1,1,8,5,4,4,4,3,2,1,1,6].flatMap((n,r)=>Array<number>(n).fill(r));
test('stratego setup composition, private ranks and events',()=>{
  let s=make('stratego');expect(()=>step('stratego',s,{type:'setup',ranks:Array(40).fill(0)})).toThrow();
  const first=step('stratego',s,{type:'setup',ranks:inventory});
  expect((view('stratego',first).board as unknown[]).filter(Boolean).length).toBe(0);
  expect(JSON.stringify(games.stratego.getPublicEvents(s,first)).includes('ranks')).toBe(false);
  expect((games.stratego.getPlayerView(first,'B').privateStateForActor!.ownBoard as unknown[]).filter(Boolean).length).toBe(0);
  s=step('stratego',first,{type:'setup',ranks:inventory});
  const pub=view('stratego',s).board as {rank:number|null}[];expect(pub.filter(Boolean).every(p=>p.rank===null)).toBe(true);
  const own=games.stratego.getPlayerView(s,'A').privateStateForActor!.ownBoard as {rank:number|null;seat:number}[];
  expect(own.filter(p=>p?.seat===0&&p.rank!==null).length).toBe(40);expect(own.filter(p=>p?.seat===1&&p.rank!==null).length).toBe(0);
});
type Strat=GameState&{board:({seat:Seat;rank:number;revealed:boolean;moved:boolean}|null)[];ready:Pair<boolean>;track:Pair<unknown>;ply:number};
function battle(attacker:number,defender:number){const s=make('stratego') as Strat;s.ready=[true,true];s.board[30]={seat:0,rank:attacker,revealed:false,moved:false};s.board[40]={seat:1,rank:defender,revealed:false,moved:false};s.board[90]={seat:1,rank:4,revealed:false,moved:false};return step('stratego',s,xm(30,40));}
test('stratego miner disarms bombs, spy attacks marshal, equal ranks both disappear',()=>{
  expect(view('stratego',battle(3,11)).battle).toMatchObject({outcome:'attacker'});expect(view('stratego',battle(1,10)).battle).toMatchObject({outcome:'attacker'});
  expect(view('stratego',battle(4,11)).battle).toMatchObject({outcome:'defender'});expect(view('stratego',battle(5,5)).battle).toMatchObject({outcome:'both'});
  expect(battle(2,0).result).toEqual({status:'win',winnerId:'A',reasonCode:'FLAG'});
});
test('stratego long scout move reveals rank and cannot cross lakes',()=>{
  const s=make('stratego') as Strat;s.ready=[true,true];s.result=ongoing;s.board[30]={seat:0,rank:2,revealed:false,moved:false};s.board[32]={seat:0,rank:2,revealed:false,moved:false};s.board[90]={seat:1,rank:4,revealed:false,moved:false};
  expect(()=>step('stratego',s,xm(32,62))).toThrow();const n=step('stratego',s,xm(30,60));expect((view('stratego',n).board as unknown[])[60]).toMatchObject({seat:0,rank:2,moved:true});
});
