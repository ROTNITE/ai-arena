import { expect,test } from 'vitest';
import { attachChessClock,chessCategory,chessControlKey,chessMoveBudget,chessTimeControlSchema,chessTimePresets,clockPrompt,compactTimedChessPacket,chessRatingKey,type ChessClockView } from '../../packages/core/src/chess-clock.js';
import { games } from '../../packages/core/src/registry.js';
import { chessCaptures,chessCaptureTimeline,chessFlagResult,chessPgn } from '../../packages/core/src/games/chess.js';
import type { GameState } from '../../packages/core/src/game.js';
import { cacheReadyPacket } from '../../packages/protocol/src/performance.js';

const start=()=>games.chess.createInitialState({playerIds:['white','black'],seed:'clock',config:{}});
const move=(state:GameState,uci:string)=>games.chess.applyAction(state,state.players[state.turn],{type:'move',from:uci.slice(0,2),to:uci.slice(2,4),promotion:uci[4]??null});
const position=(fen:string):GameState=>({...start(),initialFen:fen,fen,turn:fen.split(' ')[1]==='w'?0:1} as GameState);

test('all presets are distinct, valid and categorized; custom input is bounded',()=>{
  expect(chessTimePresets).toHaveLength(21);
  const keys=new Set<string>();
  for(const {id,group,...control} of chessTimePresets){
    expect(id).toBeTruthy();expect(chessTimeControlSchema.parse(control)).toEqual(control);
    expect(chessCategory(control)).toBe(group);
    keys.add(chessControlKey(control));
  }
  expect(keys.size).toBe(chessTimePresets.length);
  for(const raw of [{baseSeconds:0,incrementSeconds:0},{baseSeconds:180,incrementSeconds:-1},{baseSeconds:180,incrementSeconds:0,autoPauseSeconds:1},{baseSeconds:180,incrementSeconds:0,stage:{afterMoves:0,bonusSeconds:30}}])expect(chessTimeControlSchema.safeParse(raw).success).toBe(false);
});
test('budgets remain below the bank and update with player, phase, cap and time trouble',()=>{
  const clock:ChessClockView={control:{baseSeconds:5400,incrementSeconds:30,stage:{afterMoves:40,bonusSeconds:1800}},remainingMs:[5000000,3400],activeSeat:1,running:true,started:true};
  expect(chessMoveBudget(clock,0,0,true).targetMs).toBeLessThanOrEqual(120000);
  expect(chessMoveBudget(clock,1,39,true).targetMs).toBeLessThan(3400);
  expect(chessMoveBudget({...clock,control:{...clock.control,autoPauseSeconds:30}},0,0,true).targetMs).toBeLessThanOrEqual(30000);
  expect(clockPrompt(clock,1,39,true)).toContain('YOUR_REMAINING_MS: 3400');
  expect(clockPrompt(clock,1,39,true)).toContain('ЦЕЙТНОТ');
  expect(clockPrompt(clock,0,0,false)).not.toContain('MAX_AUTOMATIC_WAIT_MS');
  const template='=== AI ARENA / CHAT PROTOCOL v1.2 ===\nDECISION_ID: test\n[RULES]\nRules\n[/RULES]\n[LEGAL_ACTIONS]\n{"choices":[]}\n[/LEGAL_ACTIONS]\n[RESPONSE_FORMAT]\nACTION\n[/RESPONSE_FORMAT]\nВерни DECISION_ID без изменений.\n=== END ===';
  const first=attachChessClock(template,clock,1,39,true);
  const next=attachChessClock(cacheReadyPacket(first,true),{...clock,remainingMs:[5000000,1200]},1,39,true);
  expect(next.match(/\[CHESS_CLOCK\]/g)).toHaveLength(1);
  expect(next).toContain('YOUR_REMAINING_MS: 1200');
  expect(next).not.toContain('YOUR_REMAINING_MS: 3400');
});
test('captures reflect real captured color, en passant, and a captured promoted queen',()=>{
  const states=[start()];
  for(const uci of ['e2e4','d7d5','e4d5','d8d5'])states.push(move(states.at(-1)!,uci));
  expect(chessCaptures(states[3])).toEqual([['p'],[]]);
  expect(chessCaptures(states[4])).toEqual([['p'],['P']]);
  const ep=['e2e4','a7a6','e4e5','d7d5','e5d6'].reduce(move,start());
  expect(chessCaptures(ep)).toEqual([['p'],[]]);
  const promotion=['a7a8q','b8a8'].reduce(move,position('1r5k/P7/8/8/8/8/8/7K w - - 0 1'));
  expect(chessCaptures(promotion)).toEqual([[],['Q']]);
  const corrected=[...states,states[2],move(states[2],'e4e5')];
  expect(chessCaptureTimeline(corrected.map((state,revision)=>({state,revision})))).toMatchObject({3:[['p'],[]],4:[['p'],['P']],5:[[],[]],6:[[],[]]});
});
test('flagging side loses unless opponent cannot mate; PGN records time control',()=>{
  expect(chessFlagResult(start(),0)).toEqual({status:'win',winnerId:'black',reasonCode:'CHESS_FLAG_FALL'});
  const bare=position('7k/8/8/8/8/8/Q7/K7 w - - 0 1');
  expect(chessFlagResult(bare,0)).toEqual({status:'draw',reasonCode:'CHESS_FLAG_DRAW'});
  expect(chessFlagResult(bare,1)).toMatchObject({winnerId:'white',reasonCode:'CHESS_FLAG_FALL'});
  expect(chessFlagResult(position('7k/8/8/8/8/8/N7/K7 w - - 0 1'),1)).toMatchObject({status:'draw'});
  expect(chessPgn(start(),['White','Black'],{baseSeconds:180,incrementSeconds:2})).toContain('[TimeControl "180+2"]');
});

test('delay and quality options preserve old rating keys and distinguish the new rules',()=>{
  const base={baseSeconds:180,incrementSeconds:2};
  expect(chessRatingKey(base)).toBe('180:2:0:0:auto120');
  expect(chessRatingKey({...base,delaySeconds:0})).toBe(chessRatingKey(base));
  expect(chessRatingKey({...base,delaySeconds:3})).not.toBe(chessRatingKey(base));
  const quality={mode:'per_move' as const,baseSeconds:60,incrementSeconds:0,delaySeconds:3};
  expect(chessTimeControlSchema.safeParse(quality).success).toBe(true);
  for(const bad of [{...quality,incrementSeconds:1},{...quality,baseSeconds:301},{...quality,autoPauseSeconds:60},{...base,delaySeconds:11}])expect(chessTimeControlSchema.safeParse(bad).success).toBe(false);
  const c:ChessClockView={control:quality,remainingMs:[60000,60000],activeSeat:0,running:true,started:true,delayRemainingMs:2500};
  const text=clockPrompt(c,0,0,true,true);
  expect(text).toContain('CLOCK_POLICY: PER_MOVE_UNRATED');expect(text).toContain('HARD_DEADLINE_MS: 62500');
  expect(text).toContain('RETRY: 1');expect(text).toContain('MOVE_LIMIT_MS: 60000');
  expect(text).not.toContain('MAX_AUTOMATIC_WAIT_MS');
  expect(chessMoveBudget(c,0,0,true).targetMs).toBe(34200);
});
test('compact timed packet represents every legal chess choice without changing the JSON reply protocol',()=>{
  const states=[start(),position('1r5k/P7/8/8/8/8/8/7K w - - 0 1'),position('r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1')];
  for(const state of states){
    const choices=games.chess.getLegalActions(state,state.players[state.turn]).choices!;
    const packet='DECISION_ID: test\n[LEGAL_ACTIONS]\n'+JSON.stringify({schema:{large:'schema'},choices})+'\n[/LEGAL_ACTIONS]\n[RESPONSE_FORMAT]\nACTION\n[/RESPONSE_FORMAT]';
    const short=compactTimedChessPacket(packet);
    const decoded=JSON.parse(short.split('[LEGAL_ACTIONS]\n')[1].split('\n[/LEGAL_ACTIONS]')[0]) as {moves:string[];otherActions:unknown[]};
    const reconstructed=[...decoded.moves.map(uci=>({type:'move',from:uci.slice(0,2),to:uci.slice(2,4),promotion:uci[4]??null})),...decoded.otherActions];
    expect(reconstructed).toEqual(choices);
    expect(compactTimedChessPacket(short)).toBe(short);
    expect(short).toContain('[RESPONSE_FORMAT]\nACTION');
    expect(Buffer.byteLength(short)).toBeLessThan(Buffer.byteLength(packet));
  }
  expect(compactTimedChessPacket('unrecognized')).toBe('unrecognized');
  const unknown='\n[LEGAL_ACTIONS]\n{"choices":[{"type":"move","from":"a1","to":"a2","custom":true}]}\n[/LEGAL_ACTIONS]';
  expect(compactTimedChessPacket(unknown)).toBe(unknown);
});
