import { mkdtempSync,rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect,test } from 'vitest';
import { openStore } from '../../apps/server/src/db/store.js';
import { Arena } from '../../apps/server/src/services/arena.js';
import { DesktopTraces,startDesktopTrace } from '../../apps/server/src/services/desktop-trace.js';

test('upgrade from schema 2 preserves prior data and interrupted diagnostic checkpoints',()=>{
  const dir=mkdtempSync(join(tmpdir(),'arena-trace-test-'));
  const file=join(dir,'arena.sqlite');
  let store=openStore(file,2);
  try {
    let arena=new Arena(store);
    const entrants=['Original A','Original B'].map(name=>arena.saveParticipant({model:name,displayName:name}).id);
    const tour=arena.startTournament(arena.createTournament({title:'Existing tournament',game:'tictactoe',entrants}).id);
    const match=arena.startMatch(tour.rounds[0].matches[0].id);
    const expected=arena.currentDecision(match.id)?.id;
    store.db.close();
    store=openStore(file);
    arena=new Arena(store);
    expect(arena.currentDecision(match.id)?.id).toBe(expected);
    const db=new DesktopTraces(store);
    const trace=startDesktopTrace({kind:'move',runId:'test',profile:'classic',matchId:match.id,decisionId:expected},db.save);
    trace.add({kind:'status_start'});
    trace.add({kind:'chat_dispatch'});
    store.db.close();
    store=openStore(file);
    expect(new DesktopTraces(store).read(match.id)[0]).toMatchObject({
      outcome:'interrupted',decisionId:expected,events:[{kind:'status_start'},{kind:'chat_dispatch'}],
    });
    new Arena(store).deleteTournament(tour.id);
    expect(new DesktopTraces(store).read(match.id)).toEqual([]);
  } finally {
    store.db.close();
    rmSync(dir,{force:true,recursive:true});
  }
});
