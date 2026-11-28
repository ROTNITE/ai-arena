import { expect, test } from 'vitest';
import { games } from '../../packages/core/src/registry.js';
import { cacheReadyPacket } from '../../packages/protocol/src/performance.js';
import { fairnessSchema, renderPrompt } from '../../packages/protocol/src/index.js';
import { reportModel, startDesktopTrace, summarize } from '../../apps/server/src/services/desktop-trace.js';
import type { DesktopTrace } from '../../packages/shared/src/desktop-trace.js';

function section(prompt:string,name:string) { return prompt.split('['+name+']\n')[1].split('\n[/'+name+']')[0]; }
test('reorders a stable prefix without changing state, public history or response protocol, preserves every legal choice',()=>{
  const game=games.chess;
  const state=game.createInitialState({playerIds:['A','B'],seed:'test',config:{}});
  const legal={...game.getLegalActions(state,'A'), choices:[...game.getLegalActions(state,'A').choices??[],
    {type:'move',from:'a7',to:'a8',promotion:'n'}]};
  const input={matchId:'first',gameId:'game',decisionId:'d1',turn:2,revision:1,ruleset:game.rulesetVersion,
    name:'A',side:'Белые',opponent:'Б',fairness:fairnessSchema.parse({speechMode:'DIALOGUE'}),
    rules:game.formatPromptRules({}),view:game.getPlayerView(state,'A'),legal,history:[{type:'move',san:'e4'}],say:'Привет'};
  const original=renderPrompt(input);
  const fast=cacheReadyPacket(original,true);
  for(const name of ['RULES','YOUR_VISIBLE_STATE','PUBLIC_RECENT_HISTORY','OPPONENT_SAY','RESPONSE_FORMAT'])
    expect(section(fast,name)).toBe(section(original,name));
  const restore=JSON.parse(section(fast,'LEGAL_ACTIONS'));
  expect(restore.choices.at(-1).promotion).toBe('n');
  for(const c of restore.choices) if(c.type==='move' && c.promotion===undefined) c.promotion=null;
  expect(restore).toEqual(legal);
  const prefix=(text:string)=>text.split('MATCH_ID: ')[0];
  expect(prefix(fast)).toBe(prefix(cacheReadyPacket(renderPrompt({...input,matchId:'later',decisionId:'d2',turn:3}),true)));
  expect(Buffer.byteLength(fast)).toBeLessThan(Buffer.byteLength(original));
  expect(cacheReadyPacket('custom protocol text',true)).toBe('custom protocol text');
  expect(section(cacheReadyPacket(original,false),'LEGAL_ACTIONS')).toBe(section(original,'LEGAL_ACTIONS'));
});
test('keeps bounded timing samples and never copies arbitrary trace keys',()=>{
  let result:DesktopTrace|undefined;
  const trace=startDesktopTrace({runId:'run',matchId:'match',profile:'fast',kind:'move',modelId:'model'},v=>{result=v;});
  trace.add({...{kind:'chat_dispatch'} as const, privatePacket:'private user prompt'} as {kind:'chat_dispatch'});
  for(let i=0;i<140;i++) trace.add({kind:'stream_progress',bytes:i});
  trace.add({kind:'judge_done',code:'OK'});
  trace.finish('accepted');
  expect(result!.events.length).toBe(96);
  expect(result!.dropped).toBeGreaterThan(0);
  expect(result!.events.at(0)?.kind).toBe('chat_dispatch');
  expect(result!.events.at(-1)?.kind).toBe('judge_done');
  expect(JSON.stringify(result)).not.toContain('private user prompt');
  expect(reportModel('something?token=private')).not.toContain('private');
  expect(summarize([result!])[0].total?.n).toBe(1);
});
