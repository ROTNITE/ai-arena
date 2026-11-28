import { randomUUID } from 'node:crypto';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, expect } from 'vitest';
import { createServer } from '../../apps/server/src/api.js';
import { EvaluationController } from '../../apps/server/src/analysis/controller.js';
import { Stockfish } from '../../apps/server/src/analysis/stockfish.js';
import { openStore } from '../../apps/server/src/db/store.js';
import type { GameId } from '../../packages/core/src/game.js';
import { games } from '../../packages/core/src/registry.js';

function start(game: GameId, arena: ReturnType<typeof createServer>['arena']) {
  const entrants=['Alpha','Beta'].map(model=>arena.saveParticipant({displayName:model,model}).id);
  const t=arena.startTournament(arena.createTournament({title:'Analysis QA',game,entrants}).id);
  return arena.startMatch(t.rounds[0].matches[0].id);
}
test('live worker serializes and deduplicates positions, updates revision and is isolated from decision packets', async()=>{
  const { app,arena }=createServer({store:openStore(':memory:')});
  try {
    const match=start('tictactoe',arena);
    const session=match.session!;
    const base='/api/v1/gamesessions/'+session.id+'/evaluation?revision=';
    const first=await Promise.all(Array.from({length:5},()=>app.inject(base+'0')));
    expect(first.every(response=>response.statusCode===200)).toBe(true);
    expect(first.map(response=>response.json())).toEqual(Array(5).fill(first[0].json()));
    expect(first[0].json()).toMatchObject({sessionId:session.id,revision:0,evaluation:{method:'solved',draw:100}});
    for (const cell of ['A1','B1','A2','B2','A3']) {
      const decision=arena.currentDecision(match.id)!;
      expect(decision.packet.text).not.toMatch(/evaluation|\bWDL\b|позиционный поиск/i);
      expect(arena.submit(decision.id,{clientRequestId:randomUUID(),expectedRevision:decision.revision,
        rawResponse:'DECISION_ID: '+decision.id+'\nACTION: '+JSON.stringify({type:'place',cell})}).accepted).toBe(true);
      expect((await app.inject(base+decision.revision)).statusCode).toBe(409);
      const after=await app.inject(base+(decision.revision+1));
      expect(after.json().evaluation).not.toBeNull();
    }
    const end=(await app.inject(base+'5')).json();
    expect(end.evaluation).toEqual({method:'result',wins:[100,0],draw:0});
  } finally { await app.close(); }
});
test.each(['holdem','durak','battleship'] as const)('analysis exposes no private %s fields, even after public events',async game=>{
  const {app,arena}=createServer({store:openStore(':memory:')});
  try {
    const match=start(game,arena);
    const session=match.session!;
    const input=arena.analysisPosition(session.id,0)!;
    const forbidden=/\"(?:holes|hands|deck|fleets|fleet|seed|privateStateForActor)\"\s*:/i;
    expect(JSON.stringify(input)).not.toMatch(forbidden);
    const out=await app.inject('/api/v1/gamesessions/'+session.id+'/evaluation?revision=0');
    expect(out.statusCode).toBe(200);
    expect(out.json().evaluation).not.toBeNull();
    expect(out.body).not.toMatch(forbidden);
  } finally {await app.close();}
});
test.skipIf(process.platform==='win32')('native UCI contract uses bounded search and keeps native outputs off of public DTOs',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'arena-uci-'));
  const binary=join(dir,'fake-stockfish');
  writeFileSync(binary,`#!${process.execPath}
const fs=require('node:fs');
const rl=require('node:readline').createInterface({input:process.stdin});
rl.on('line',x=>{
 fs.appendFileSync('commands.log',x+'\\n');
 if(x==='uci') console.log('id name Stockfish Test\\noption name UCI_ShowWDL type check default false\\nuciok');
 if(x==='isready') console.log('readyok');
 if(x.startsWith('go ')) console.log('info depth 12 score cp 31 wdl 210 660 130 nodes 54321 pv e2e4\\nbestmove e2e4');
});
`);
  chmodSync(binary,0o700);
  const controller=new EvaluationController(new Stockfish(binary));
  try {
    const state=games.chess.createInitialState({playerIds:['a','b'],seed:'uci',config:{}});
    const i={game:games.chess.id,board:games.chess.getPublicState(state),seats:state.players,result:state.result};
    const result=await controller.get(i);
    expect(result).toMatchObject({method:'stockfish',wins:[21,13],draw:66,depth:12});
    expect(JSON.stringify(result)).not.toContain('e2e4');
    await controller.get(i);
    const commands=readFileSync(join(dir,'commands.log'),'utf8');
    expect(commands).toContain('setoption name Threads value 1');
    expect(commands).toContain('setoption name Hash value 8');
    expect(commands.match(/go nodes 60000 movetime 550/g)).toHaveLength(1);
  } finally { await controller.close(); rmSync(dir,{recursive:true,force:true}); }
});
