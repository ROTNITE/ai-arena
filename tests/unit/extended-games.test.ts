import { expect, test } from 'vitest';
import { games } from '../../packages/core/src/registry.js';
import { type GameId, type GameState } from '../../packages/core/src/game.js';
const create=(game:GameId)=>games[game].createInitialState({playerIds:['A','B'],seed:'extended-qa',config:{}});
const step=(game:GameId,s:GameState,a:unknown)=>games[game].applyAction(s,s.players[s.turn],a);
const play=(game:GameId,actions:unknown[],start=create(game))=>actions.reduce<GameState>((s,a)=>step(game,s,a),start);
const place=(index:number)=>({type:'place',index});
const view=(game:GameId,s:GameState)=>games[game].getPublicState(s);

test('gomoku wins on five contiguous stones, not on wrapped rows',()=>{
  const state=play('gomoku',[0,15,1,16,2,17,3,18,4].map(place));expect(state.result).toMatchObject({status:'win',winnerId:'A'});
  expect(()=>step('gomoku',state,place(5))).toThrow();
});
test('hex connects opposing edges through six-neighbor graph',()=>{
  const actions=Array.from({length:11},(_,i)=>i===10?[place(110)]:[place(i*11),place(i*11+1)]).flat();expect(play('hex',actions).result).toMatchObject({winnerId:'A'});
});
test('ultimate enforces the next local board',()=>{
  let s=step('ultimate',create('ultimate'),place(5));expect(view('ultimate',s).forced).toBe(5);expect(()=>step('ultimate',s,place(0))).toThrow();s=step('ultimate',s,place(45));expect(view('ultimate',s).forced).toBe(0);
});
test('pentago rotates a quadrant with no mutation of input',()=>{
  const s=create('pentago'),n=step('pentago',s,{type:'place',index:0,quadrant:0,direction:1});expect((view('pentago',n).board as unknown[])[12]).toBe(0);expect(view('pentago',n).last).toBe(12);expect((view('pentago',s).board as unknown[]).every(v=>v===null)).toBe(true);
});
test('nim last object wins and oversized removal is illegal',()=>{
  const s=create('nim');expect(()=>step('nim',s,{type:'take',heap:0,count:2})).toThrow();const n=play('nim',[1,3,5,7,9].map((count,heap)=>({type:'take',heap,count})));expect(n.result).toMatchObject({winnerId:'A'});
});
test('kalah preserves seeds and permits extra turns',()=>{
  const s=step('kalah',create('kalah'),{type:'sow',pit:2});expect(s.turn).toBe(0);expect((view('kalah',s).pits as number[]).reduce((a,b)=>a+b,0)).toBe(48);expect(()=>step('kalah',s,{type:'sow',pit:7})).toThrow();
});
test('quarto chooses opponent piece and rejects duplicate pieces',()=>{
  let s=step('quarto',create('quarto'),{type:'choose',piece:7});expect(s.turn).toBe(1);s=step('quarto',s,place(0));expect(s.turn).toBe(1);expect((view('quarto',s).board as unknown[])[0]).toBe(7);expect(()=>step('quarto',s,{type:'choose',piece:7})).toThrow();
});
test('boxes awards the completing player an additional move',()=>{
  const s=play('boxes',[0,4,20,21].map(index=>({type:'edge',index})));expect((view('boxes',s).boxes as unknown[])[0]).toBe(1);expect(s.turn).toBe(1);
});
test('go captures, rejects suicide and ends after two passes',()=>{
  let s=play('go',[1,0,9].map(place));expect((view('go',s).board as unknown[])[0]).toBeNull();expect(view('go',s).captures).toEqual([1,0]);expect(()=>step('go',s,place(0))).toThrow();s=play('go',[{type:'pass'},{type:'pass'}],s);expect(s.result.status).not.toBe('ongoing');
});
test('quoridor prohibits crossed and overlapping walls',()=>{
  const s=step('quoridor',create('quoridor'),{type:'wall',index:0,direction:'h'});expect(()=>step('quoridor',s,{type:'wall',index:0,direction:'v'})).toThrow();expect(()=>step('quoridor',s,{type:'wall',index:1,direction:'h'})).toThrow();expect(view('quoridor',s).remaining).toEqual([9,10]);
});
test('amazons allows an arrow on vacated origin and forbids jumping',()=>{
  const s=create('amazons');expect(()=>step('amazons',s,{type:'move',from:3,to:6,arrow:3})).toThrow();const n=step('amazons',s,{type:'move',from:3,to:13,arrow:3});expect((view('amazons',n).board as unknown[])[3]).toBe('arrow');
});
test.each(['bulls','mastermind'] as const)('%s keeps the code and other entrant feedback private, resolves equal round fairly',game=>{
  let s=create(game);const secret=(s as GameState&{secret:string}).secret;expect(view(game,s)).not.toHaveProperty('secret');s=step(game,s,{type:'guess',guess:secret});expect(s.result.status).toBe('ongoing');expect(games[game].getPlayerView(s,'B').privateStateForActor).toMatchObject({guesses:[]});expect(view(game,s)).not.toHaveProperty('history');s=step(game,s,{type:'guess',guess:secret});expect(s.result).toMatchObject({status:'draw',reasonCode:'SAME_ROUND'});
});
test('rps commits without disclosing first gesture',()=>{
  let s=step('rps',create('rps'),{type:'choose',gesture:'rock'});expect(view('rps',s)).not.toHaveProperty('pending');expect(view('rps',s).rounds).toEqual([]);s=step('rps',s,{type:'choose',gesture:'scissors'});expect(view('rps',s).score).toEqual([1,0]);
});
test('sudoku rejects incorrect solutions as a loss against a correct solution',()=>{
  let s=create('sudoku');const board=[...(view('sudoku',s).puzzle as number[])];
  function solve():boolean{const i=board.indexOf(0);if(i<0)return true;const r=Math.floor(i/9),c=i%9;for(let n=1;n<=9;n++){if(Array.from({length:9},(_,k)=>[board[r*9+k],board[k*9+c],board[(Math.floor(r/3)*3+Math.floor(k/3))*9+Math.floor(c/3)*3+k%3]]).flat().includes(n))continue;board[i]=n;if(solve())return true;board[i]=0;}return false;}
  expect(solve()).toBe(true);s=step('sudoku',s,{type:'solve',board});expect(view('sudoku',s)).not.toHaveProperty('solutions');s=step('sudoku',s,{type:'solve',board:Array(81).fill(1)});expect(s.result).toMatchObject({winnerId:'A'});
});
test('nonogram checks row and column clues without exposing the picture',()=>{
  let s=create('nonogram');const board=(s as GameState&{puzzle:number[]}).puzzle;expect(view('nonogram',s)).not.toHaveProperty('puzzle');s=step('nonogram',s,{type:'solve',board});s=step('nonogram',s,{type:'solve',board:Array(49).fill(0)});expect(s.result).toMatchObject({winnerId:'A'});
});
test('2048 merges once, spawns deterministically and hides the other board',()=>{
  const s=step('tiles2048',create('tiles2048'),{type:'move',direction:'left'});expect(games.tiles2048.getPlayerView(s,'A').privateStateForActor).toMatchObject({score:4,board:[4,2,...Array(14).fill(0)]});expect(view('tiles2048',s)).not.toHaveProperty('boards');expect(games.tiles2048.getPlayerView(s,'B').privateStateForActor).toMatchObject({score:0});
});
test('sokoban level has a legal solution and both players retain independent boards',()=>{
  let s=create('sokoban');const moves=['left','up','right','right','up','right','down','down'];for(const direction of moves){s=step('sokoban',s,{type:'move',direction});s=step('sokoban',s,{type:'move',direction});}expect(s.result).toMatchObject({status:'draw'});
});
test('wordle and quiz reveal neither secret nor pending answer',()=>{
  let s=create('wordle');const word=(s as GameState&{secret:string}).secret;s=step('wordle',s,{type:'guess',word});expect(view('wordle',s)).not.toHaveProperty('secret');s=step('wordle',s,{type:'guess',word});expect(s.result.status).toBe('draw');
  const q=step('quiz',create('quiz'),{type:'answer',index:0});expect(view('quiz',q)).not.toHaveProperty('pending');expect(view('quiz',q).history).toEqual([]);
});

test('spectator 2048 shows accepted tiles and scores without modifying public or actor views',()=>{
  const initial=create('tiles2048'),s=step('tiles2048',initial,{type:'move',direction:'left'});
  const before=view('tiles2048',s),visible=games.tiles2048.getSpectatorState(s)!;
  expect(visible.boards).toEqual([[4,2,...Array(14).fill(0)],[2,2,...Array(14).fill(0)]]);
  expect(visible.score).toEqual([4,0]);
  expect(before).not.toHaveProperty('boards');
  expect(games.tiles2048.getPlayerView(s,'B').publicState).toEqual(before);
  expect(games.tiles2048.getPlayerView(s,'B').privateStateForActor).toMatchObject({board:[2,2,...Array(14).fill(0)],score:0});
  (visible.boards as number[][])[0][0]=999;
  expect(games.tiles2048.getSpectatorState(s)!.boards).toEqual([[4,2,...Array(14).fill(0)],[2,2,...Array(14).fill(0)]]);
});
test('spectator Wordle shows committed guesses and feedback but not the answer or opponent view',()=>{
  const s=step('wordle',create('wordle'),{type:'guess',word:'qqqqq'});
  const spectator=games.wordle.getSpectatorState(s)!;
  expect(spectator.wordHistory).toEqual([[{word:'qqqqq',marks:[0,0,0,0,0]}],[]]);
  expect(spectator).not.toHaveProperty('secret');
  expect(view('wordle',s)).not.toHaveProperty('wordHistory');
  expect(games.wordle.getPlayerView(s,'B').privateStateForActor).toEqual({guesses:[]});
});
test('spectator Sokoban, deduction and submitted puzzles show only committed progress',()=>{
  const sok=step('sokoban',create('sokoban'),{type:'move',direction:'left'});
  expect(games.sokoban.getSpectatorState(sok)!.boards).toMatchObject([{player:34},{player:35}]);
  expect(view('sokoban',sok)).not.toHaveProperty('boards');
  for(const game of ['bulls','mastermind'] as const){
    const s=step(game,create(game),{type:'guess',guess:'1234'});
    expect(games[game].getSpectatorState(s)!.history).toMatchObject([[{guess:'1234'}],[]]);
    expect(games[game].getSpectatorState(s)).not.toHaveProperty('secret');
    expect(view(game,s)).not.toHaveProperty('history');
  }
  const n=step('nonogram',create('nonogram'),{type:'solve',board:Array(49).fill(0)});
  expect(games.nonogram.getSpectatorState(n)!.solutions).toEqual([Array(49).fill(0),null]);
  expect(games.nonogram.getSpectatorState(n)).not.toHaveProperty('puzzle');
  expect(view('nonogram',n)).not.toHaveProperty('solutions');
  const s=step('sudoku',create('sudoku'),{type:'solve',board:Array(81).fill(1)});
  expect(games.sudoku.getSpectatorState(s)!.solutions).toEqual([Array(81).fill(1),null]);
  expect(view('sudoku',s)).not.toHaveProperty('solutions');
  expect(games.rps.getSpectatorState(create('rps'))).toBe(undefined);
});
