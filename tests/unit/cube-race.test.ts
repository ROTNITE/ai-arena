import {expect,test} from 'vitest';
import {Cube,FACE_IDS,inverse} from '../../packages/core/src/cubic-engine.js';
import {cubeScramble,cubeFromMoves,cubeFromBoard,cubeFacelets,cubePrompt,parseCubeReply,cubeConfigSchema,cubeStandings,type CubeRace,type CubeLane} from '../../packages/core/src/cube-race.js';
test('CUBIC preserves every face and color for 1000 seeded scrambles, clone and exact inverse',()=>{
 const seen=new Set<string>(),solved=new Cube().snapshot();
 for(let i=0;i<1000;i++){
  const seed='stress/'+i,moves=cubeScramble(seed,1);
  expect(moves).toHaveLength(22);expect(moves).toEqual(cubeScramble(seed,1));expect(moves).not.toEqual(cubeScramble(seed,2));
  const cube=cubeFromMoves(moves),facelets=cubeFacelets(cube);
  expect(cube.solved()).toBe(false);expect(cube.cubies).toHaveLength(26);
  expect(new Set(cube.cubies.map(c=>c.p.join(','))).size).toBe(26);
  const colors=Object.values(facelets).join('');
  for(const f of FACE_IDS){expect(facelets[f][4]).toBe(f);expect([...colors].filter(c=>c===f)).toHaveLength(9)}
  seen.add(cube.snapshot());const clone=cubeFromBoard(cube.cubies);
  for(const m of moves.toReversed().map(inverse))clone.apply(m);
  expect(clone.solved()).toBe(true);expect(clone.snapshot()).toBe(solved);expect(cube.solved()).toBe(false);
 }
 expect(seen.size).toBe(1000);
},30000);
test('standard clockwise geometry, half turns and all move inverses',()=>{
 const cube=new Cube();
 cube.apply('R');expect(cubeFacelets(cube)).toMatchObject({U:'UUFUUFUUF',F:'FFDFFDFFD',D:'DDBDDBDDB',B:'UBBUBBUBB',R:'RRRRRRRRR',L:'LLLLLLLLL'});
 for(const f of FACE_IDS){
  const c=new Cube();for(let i=0;i<4;i++)c.apply(f);expect(c.solved()).toBe(true);
  c.apply(f+'2');c.apply(f+'2');expect(c.solved()).toBe(true);c.apply(f);c.apply(inverse(f));expect(c.solved()).toBe(true);
 }
});
test('only bound, bounded, valid outer-layer move arrays; no seed or move history disclosure',()=>{
 const cube=cubeFromMoves(cubeScramble('secret-reproducible-seed',1)),id='decision-uuid',prefix='DECISION_ID: '+id+'\nACTION: ';
 expect(parseCubeReply(prefix+'{"moves":["R","U\'","F2"]}',id)).toEqual(['R',"U'",'F2']);
 for(const v of [{moves:[]},{moves:['M']},{moves:['x']},{moves:['R3']},{moves:['U2\'']},{moves:['R'],time:1},{moves:Array(81).fill('R')}])expect(parseCubeReply(prefix+JSON.stringify(v),id)).toBeNull();
 expect(parseCubeReply(prefix+'{"moves":["R"]}','other')).toBeNull();expect(parseCubeReply(prefix+'{"moves":["R"]}\nextra',id)).toBeNull();
 const prompt=cubePrompt(cube,id,12345,400);expect(prompt).toContain('FACELETS: '+JSON.stringify(cubeFacelets(cube)));expect(prompt).not.toContain('secret-reproducible-seed');
 const cfg={title:'test',participantIds:['550e8400-e29b-41d4-a716-446655440000','550e8400-e29b-41d4-a716-446655440001']};
 expect(cubeConfigSchema.safeParse(cfg).success).toBe(true);expect(cubeConfigSchema.safeParse({...cfg,participantIds:[cfg.participantIds[0],cfg.participantIds[0]]}).success).toBe(false);expect(cubeConfigSchema.safeParse({...cfg,limitSeconds:601}).success).toBe(false);
});
test('Ao5 trims best/worst, allows one DNF, rejects two DNF, handles ties and interruption',()=>{
 const series:Record<string,(number|null)[]>={a:[1000,2000,3000,4000,9000],b:[1000,2000,3000,4000,null],c:[100,200,300,null,null],d:[900,2000,3000,4000,7000],e:[1000,2000,3000,4000,8000]};
 const entrants=Object.keys(series).map(id=>({id,displayName:id}));
 const rounds=Array.from({length:5},(_,i)=>({index:i+1,initial:[],lanes:entrants.map(p=>({participantId:p.id,status:series[p.id][i]===null?'dnf':'solved',timeMs:series[p.id][i]??undefined,board:[],progress:54,moves:[],requests:1,invalidReplies:0}) as CubeLane)}));
 const race={format:'ao5',status:'completed',entrants,rounds} as Pick<CubeRace,'format'|'status'|'entrants'|'rounds'>;
 const rows=cubeStandings(race);expect(rows.map(r=>r.participantId)).toEqual(['d','a','b','e','c']);
 expect(rows.map(r=>r.rank)).toEqual([1,2,2,2,null]);expect(rows.map(r=>r.averageMs)).toEqual([3000,3000,3000,3000,null]);
 expect(cubeStandings({...race,status:'interrupted'}).every(r=>r.rank===null)).toBe(true);
 expect(cubeStandings({...race,rounds:rounds.slice(0,4)}).every(r=>!r.complete&&r.rank===null)).toBe(true);
});
