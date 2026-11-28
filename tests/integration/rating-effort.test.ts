import { randomUUID } from 'node:crypto';
import { expect,test } from 'vitest';
import { Arena } from '../../apps/server/src/services/arena.js';
import { openStore } from '../../apps/server/src/db/store.js';
import type { Effort } from '../../packages/shared/src/effort.js';
test('the same profile keeps independent Elo for each frozen effort, including rating seeding and deletion',()=>{
  const store=openStore(':memory:');
  try {
    const arena=new Arena(store);
    const a=arena.saveParticipant({model:'A-model',displayName:'A player'}).id;
    const b=arena.saveParticipant({model:'B-model',displayName:'B player'}).id;
    function run(level:Effort['level'],winnerId:string) {
      const tournament=arena.startTournament(arena.createTournament({title:level,game:'chess',entrants:[a,b],efforts:{[a]:{level}}}).id);
      const m=arena.startMatch(tournament.rounds[0].matches[0].id);
      const winner=m.participants.find(row=>row.id===winnerId)!.entrantId;
      const submit=(action:object)=>{
        const d=arena.currentDecision(m.id)!;
        return arena.submit(d.id,{clientRequestId:randomUUID(),expectedRevision:d.revision,
          rawResponse:'DECISION_ID: '+d.id+'\nACTION: '+JSON.stringify(action)});
      };
      if(arena.currentDecision(m.id)?.actor===winner) expect(submit({type:'move',from:'e2',to:'e4'}).accepted).toBe(true);
      expect(submit({type:'resign'}).accepted).toBe(true);
      return {tournament,m};
    }
    const low=run('low',a);
    const high=run('high',b);
    expect(store.get<{before_rating:number}>('SELECT before_rating FROM rating_events WHERE match_id=? AND participant_id=?',high.m.id,a)?.before_rating).toBe(1500);
    const rows=arena.rankings().filter(row=>row.id===a);
    expect(rows.map(r=>r.effort.level).sort()).toEqual(['high','low']);
    expect(rows.find(r=>r.effort.level==='low')?.elo).toBe(1516);
    expect(rows.find(r=>r.effort.level==='high')?.elo).toBeLessThan(1500);
    expect(rows.every(r=>r.matches===1)).toBe(true);
    expect(arena.preview({title:'Seed',game:'chess',entrants:[a,b],efforts:{[a]:{level:'high'}},seeding:'rating'}).rounds[0][0][0]).toBe(b);
    arena.deleteTournament(low.tournament.id);
    expect(arena.rankings().filter(row=>row.id===a).map(row=>[row.effort.level,row.elo])).toEqual([['high',1484]]);
  } finally {store.db.close();}
});

test('migration from v3 backfills historical tournament efforts before rebuilding Elo',async()=>{
  const [{mkdtempSync,rmSync},{tmpdir},{join}]=await Promise.all([import('node:fs'),import('node:os'),import('node:path')]);
  const dir=mkdtempSync(join(tmpdir(),'arena-elo-v3-')),path=join(dir,'arena.sqlite');
  let store=openStore(path,3);
  try {
    let arena=new Arena(store);
    const a=arena.saveParticipant({model:'Old A',displayName:'Old A'}).id;
    const b=arena.saveParticipant({model:'Old B',displayName:'Old B'}).id;
    for(const [index,level] of (['low','high'] as const).entries()) {
      const tournament=arena.startTournament(arena.createTournament({title:level,game:'chess',entrants:[a,b],efforts:{[a]:{level}}}).id);
      const match=tournament.rounds[0].matches[0];
      const stamp=new Date().toISOString();
      store.run("UPDATE matches SET status='COMPLETED',completed_at=?,result=? WHERE id=?",stamp,
        JSON.stringify({draw:false,method:'normal',winnerId:tournament.players.find(p=>p.id===a)!.entrantId}),match.id);
      for(const [person,score] of [[a,1],[b,0]] as const)
        store.run('INSERT INTO rating_events VALUES(?,?,?,?,?,?,?,?,?,?)',randomUUID(),match.id,person,'chess','arena-chess-1.0.0','SHOWCASE/RESUME_SNAPSHOT/SAY_VIDEO/OFF',score,
          1500+(score===1?16:-16)*index,1500+(score===1?16:-16)*(index+1),stamp);
    }
    store.db.close();
    store=openStore(path);
    arena=new Arena(store);
    expect(arena.rankings().filter(row=>row.id===a).map(row=>[row.effort.level,row.matches]).sort()).toEqual([['high',1],['low',1]]);
    expect(store.all<{before_rating:number}>('SELECT before_rating FROM rating_events WHERE participant_id=? ORDER BY rowid',a).map(row=>row.before_rating)).toEqual([1500,1500]);
  } finally {store.db.close();rmSync(dir,{force:true,recursive:true});}
});
