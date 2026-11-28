import { Chess } from 'chess.js';
import { expect, test } from 'vitest';
import { evaluatePublic } from '../../apps/server/src/analysis/worker.js';
import { parseStockfish, stockfishCommand } from '../../apps/server/src/analysis/stockfish.js';
import { split } from '../../apps/server/src/analysis/math.js';
import { games } from '../../packages/core/src/registry.js';
import type { AnalysisInput } from '../../packages/shared/src/evaluation.js';
import type { GameId, GameState } from '../../packages/core/src/game.js';

function input(game: GameId, selected?: GameState): AnalysisInput {
  const adapter=games[game];
  const state=selected??adapter.createInitialState({playerIds:['A','B'], seed:'analysis-test',config:{}});
  return {game,seats:state.players,result:state.result,board:adapter.getPublicState(state)};
}
test('Stockfish WDL uses absolute seats, ignores bound-only output and reports mate for the right side',()=>{
  const lines=[
    'info depth 10 score cp 36 wdl 182 763 55 nodes 9022 pv e2e4',
    'info depth 11 score cp 60 lowerbound wdl 252 720 28 nodes 11999',
  ];
  expect(parseStockfish(lines,false)).toMatchObject({wins:[18,6], draw:76, centipawns:36, depth:10, nodes:9022});
  expect(parseStockfish(lines,true)).toMatchObject({wins:[6,18], draw:76, centipawns:-36});
  expect(parseStockfish(['info depth 16 score mate -3 wdl 0 0 1000 nodes 5980'],true))
    .toMatchObject({wins:[100,0],draw:0,mate:{seat:0,moves:3}});
  expect(parseStockfish(['info depth 13 score cp 0'],false)).toBeUndefined();
  expect(Object.values(split([1,1,1])).flat().reduce((a,b)=>a+b,0)).toBe(100);
});
test('Stockfish receives public history including UCI promotion, ignores unsafe history and rejects unsafe FEN',()=>{
  const i=input('chess');
  const fen=String(i.board.fen);
  i.chessHistory={start:fen,moves:['e2e4','e7e5','a7a8n']};
  expect(stockfishCommand(i)).toBe('position fen '+fen+' moves e2e4 e7e5 a7a8n');
  i.chessHistory.moves.push('e7e8q\ngo infinite');
  expect(stockfishCommand(i)).toBe('position fen '+fen);
  i.board.fen=fen+'\nquit';
  expect(stockfishCommand(i)).toBeUndefined();
});
test.each(Object.keys(games) as GameId[])('all numbers for %s are bounded, sum to 100 and final results bypass estimators', game=>{
  const i=input(game);
  const value=evaluatePublic(i);
  if (['chess','durak','holdem','connect4','draughts','reversi','battleship','tictactoe'].includes(game)) {
    expect(value).not.toBeNull();
    expect([...value!.wins,value!.draw].every(n=>Number.isInteger(n)&&n>=0&&n<=100)).toBe(true);
    expect(value!.wins[0]+value!.wins[1]+value!.draw).toBe(100);
  } else expect(value).toBeNull();
  expect(evaluatePublic({...i,result:{status:'draw',reasonCode:'test'}})).toEqual({method:'result',wins:[0,0],draw:100});
  expect(evaluatePublic({...i,result:{status:'win',winnerId:'B',reasonCode:'test'}})).toEqual({method:'result',wins:[0,100],draw:0});
});
test('tic-tac-toe solves the opening draw and an imminent forced white win',()=>{
  const initial=input('tictactoe');
  expect(evaluatePublic(initial)).toMatchObject({method:'solved',wins:[0,0],draw:100});
  const tricky={...initial,board:{...initial.board,board:[0,0,null,1,1,null,null,null,null],turn:0}};
  expect(evaluatePublic(tricky)).toMatchObject({method:'solved',wins:[100,0],draw:0});
  const losing={...initial,board:{...initial.board,board:[0,0,null,0,1,null,null,1,null],turn:1}};
  expect(evaluatePublic(losing)).toMatchObject({method:'solved',wins:[100,0],draw:0});
});
test('connect four search proves mandatory tactics and flags uncertain opening positions',()=>{
  const game=games.connect4;
  let state=game.createInitialState({playerIds:['A','B'],seed:'baseline',config:{}});
  expect(evaluatePublic(input('connect4',state))!.method).toBe('search');
  for(const column of [4,3,4,3,4,2]) state=game.applyAction(state,state.players[state.turn],{type:'drop',column});
  expect(evaluatePublic(input('connect4',state))).toMatchObject({method:'solved',wins:[100,0],draw:0});
});
test('draughts detects a forced last capture using actual game rules',()=>{
  const i=input('draughts');
  const board=Array(64).fill(null);
  board[9]={seat:0,king:false}; board[18]={seat:1,king:false};
  i.board={...i.board,board,turn:0};
  expect(evaluatePublic(i)).toMatchObject({method:'solved',wins:[100,0],draw:0});
});
test('lightweight chess detects mate-in-one and favors the queen ahead instead of the side to play',()=>{
  const i=input('chess');
  i.board.fen='7k/5Q2/6K1/8/8/8/8/8 w - - 0 1';
  expect(new Chess(String(i.board.fen)).isCheckmate()).toBe(false);
  expect(evaluatePublic(i)).toMatchObject({method:'chess-light',mate:{seat:0,moves:1}});
  i.board.fen='6k1/8/8/3q4/8/8/8/6K1 w - - 0 30';
  const evaluation=evaluatePublic(i);
  expect(evaluation!.wins[1]).toBeGreaterThan(90);
});
test('hidden-game estimates use only public inputs, are repeatable, and reward a public lead',()=>{
  const d=input('durak');
  expect(evaluatePublic(d)).toEqual(evaluatePublic(structuredClone(d)));
  const b=input('battleship');
  b.board={...b.board,phase:'FIRE',turn:1,radars:[{A1:'SUNK',C5:'HIT',D5:'HIT',E5:'HIT'},{B1:'MISS',B2:'MISS'}]};
  const radar=evaluatePublic(b);
  expect(radar!.wins[0]).toBeGreaterThan(radar!.wins[1]);
  const p=input('holdem');
  p.board={...p.board,stacks:[3000,980],wagers:[0,0],pot:20,hand:39};
  expect(evaluatePublic(p)!.wins[0]).toBeGreaterThan(80);
});
