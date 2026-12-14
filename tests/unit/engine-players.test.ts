import {expect,test} from 'vitest';
import {games} from '../../packages/core/src/registry.js';
import {engineLevels,engineProfiles,engineSupports} from '../../packages/shared/src/engine-profiles.js';
import {chooseDraughts,mistakeChoice} from '../../apps/server/src/analysis/engine-search.js';
import {random} from '../../packages/core/src/random.js';
test('sixteen distinct immutable discipline profiles, monotonic budgets and real novice variation',()=>{
 expect(engineProfiles).toHaveLength(16);expect(new Set(engineProfiles.map(p=>p.id)).size).toBe(16);
 for(let i=1;i<8;i++){expect(engineLevels[i].depth).toBeGreaterThan(engineLevels[i-1].depth);expect(engineLevels[i].nodes).toBeGreaterThan(engineLevels[i-1].nodes);expect(engineLevels[i].ms).toBeGreaterThan(engineLevels[i-1].ms);expect(engineLevels[i].mistake).toBeLessThanOrEqual(engineLevels[i-1].mistake);expect(engineLevels[i].skill).toBeGreaterThanOrEqual(engineLevels[i-1].skill)}
 const state=games.chess.createInitialState({playerIds:['a','b'],seed:'test',config:{}});const novice=engineProfiles[0],master=engineProfiles[7];
 let mistakes=0;const chosen=new Set<string>();
 for(let i=0;i<1000;i++){const m=mistakeChoice(state,novice,'seed-'+i);if(m){mistakes++;chosen.add(JSON.stringify(m))}expect(mistakeChoice(state,master,'seed-'+i)).toBeUndefined()}
 expect(mistakes).toBeGreaterThan(750);expect(mistakes).toBeLessThan(930);expect(chosen.size).toBeGreaterThan(12);
 expect(engineSupports({engineId:novice.id},'draughts')).toBe(false);
},20000);
test('draughts search at all 8 levels uses legal paths on seeded midgame positions',()=>{
 const game=games.draughts,next=random('engine-stress');let state=game.createInitialState({playerIds:['a','b'],seed:'test',config:{}});
 const profiles=engineProfiles.filter(p=>p.game==='draughts');let checked=0;
 for(let i=0;i<128;i++){
  if(state.result.status!=='ongoing')state=game.createInitialState({playerIds:['a','b'],seed:'test-'+i,config:{}});
  const legal=game.getLegalActions(state,state.players[state.turn]).choices!.filter(a=>(a as {type:string}).type==='move');
  const p=profiles[i%8],action=chooseDraughts(state,p,'move-'+i);
  expect(legal).toContainEqual(action);checked++;
  state=game.applyAction(state,state.players[state.turn],i%2?action:legal[next()%legal.length]);
 }
 expect(checked).toBe(128);
},120000);
