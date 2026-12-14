import {expect,test} from 'vitest';
import {Cube,FACE_IDS,inverse} from '../../packages/core/src/cubic-engine.js';
import {cubeScramble,cubeFromMoves,cubeFromBoard,cubeFacelets,cubePrompt,parseCubeReply,cubeFastPrompt,cubeSoloPrompt,cubeElapsedMs,cubeReplayMoveCount,parseFastCubeReply,cubeDifficulties,cubeBatchLimit,cubeSettingsSchema,cubeConfigSchema,cubeStandings,type CubeRace,type CubeLane} from '../../packages/core/src/cube-race.js';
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

test('eight difficulty levels preserve v1 seed compatibility and exact geometry over 800 seeded scrambles',()=>{
 expect(cubeDifficulties.map(d=>d.turns)).toEqual([2,4,6,8,12,16,22,30]);
 for(let difficulty=1;difficulty<=8;difficulty++)for(let i=0;i<100;i++){
  const seed='difficulty/'+i,moves=cubeScramble(seed,3,difficulty),cube=cubeFromMoves(moves);
  expect(moves).toHaveLength(cubeDifficulties[difficulty-1].turns);expect(moves).toEqual(cubeScramble(seed,3,difficulty));
  expect(cube.solved()).toBe(false);expect(cubeFromMoves([...moves,...moves.toReversed().map(inverse)]).solved()).toBe(true);
  if(difficulty===7)expect(moves).toEqual(cubeScramble(seed,3));
 }
},30000);
test('v2 compact replies are decision bound and capped; prompt does not contain a copyable example',()=>{
 const cube=cubeFromMoves(cubeScramble('secret-v2',1,2)),id='00000000-0000-4000-8000-000000000001',prefix='DECISION_ID: '+id+'\n';
 expect(parseFastCubeReply(prefix+"MOVES: U R' F2",id,5)).toEqual(['U',"R'",'F2']);
 expect(parseFastCubeReply(prefix+'ACTION: {\n"moves": ["U","F2"]\n}',id,5)).toEqual(['U','F2']);
 expect(parseFastCubeReply('\x60\x60\x60text\n'+prefix+'MOVES: R\n\x60\x60\x60',id,5)).toEqual(['R']);
 for(const reply of [prefix+'MOVES: R U F B D L',prefix+'MOVES: R X',prefix+'MOVES: R\nextra',prefix+'ACTION: {"moves":["R"],"time":0}',prefix+'ACTION: {"moves":[]}',prefix+'MOVES: <placeholder>','MOVES: R','DECISION_ID: other\nMOVES: R'])expect(parseFastCubeReply(reply,id,5)).toBeNull();
 expect(cubeBatchLimit('step')).toBe(5);expect(cubeBatchLimit('speedsolve')).toBe(30);expect(cubeBatchLimit('fewest')).toBe(80);
 const prompt=cubeFastPrompt(cube,id,120000,400,25000,'step',[],undefined);
 expect(prompt).toContain('Return 1–5 sequential moves now');expect(prompt).toContain('REQUEST_DEADLINE_MS: 25000');expect(prompt).toContain('FACELETS: '+JSON.stringify(cubeFacelets(cube)));expect(prompt).not.toContain('secret-v2');expect(prompt).not.toContain('["R","U');
 expect(cubeFastPrompt(cube,id,120000,400,25000,'speedsolve',['U'], 'timeout',true)).toContain('Return 1–3 sequential moves now');
 expect(cubeSettingsSchema.safeParse({difficulty:9}).success).toBe(false);expect(cubeSettingsSchema.safeParse({pacingMs:0}).success).toBe(false);
 const cfg={title:'test',participantIds:['550e8400-e29b-41d4-a716-446655440000','550e8400-e29b-41d4-a716-446655440001'],settings:{mode:'fewest'}};
 expect(cubeConfigSchema.safeParse(cfg).success).toBe(false);expect(cubeConfigSchema.safeParse({...cfg,format:'single'}).success).toBe(true);
});
test('fewest moves ranks by actual turns, not speed, and shares equal ranks',()=>{
 const entrants=['fast','slow','tie','dnf'].map(id=>({id,displayName:id}));
 const lanes=entrants.map((p,i)=>({participantId:p.id,status:i===3?'dnf':'solved',board:[],progress:54,moves:Array([10,4,4,2][i]).fill('U'),requests:1,invalidReplies:0,timeMs:[100,1000,2000,undefined][i]}) as CubeLane);
 const race={format:'single' as const,status:'completed' as const,entrants,rounds:[{index:1,initial:[],lanes}],settings:cubeSettingsSchema.parse({mode:'fewest'})};
 const rows=cubeStandings(race);expect(rows.map(r=>r.participantId)).toEqual(['slow','tie','fast','dnf']);expect(rows.map(r=>r.rank)).toEqual([1,1,3,null]);expect(rows.map(r=>r.bestMoves)).toEqual([4,4,10,null]);
});

test('solo admits exactly one participant, stores a null total limit, and preserves competition validation',()=>{
 const first='550e8400-e29b-41d4-a716-446655440000',second='550e8400-e29b-41d4-a716-446655440001';
 const cfg={title:'Solo',participantIds:[first],format:'single',limitSeconds:null,settings:{mode:'solo'}};
 expect(cubeConfigSchema.parse(cfg)).toMatchObject({limitSeconds:null,settings:{mode:'solo'}});
 expect(cubeConfigSchema.parse({...cfg,limitSeconds:600}).limitSeconds).toBeNull();
 expect(cubeConfigSchema.safeParse({...cfg,format:'ao5'}).success).toBe(false);
 expect(cubeConfigSchema.safeParse({...cfg,participantIds:[first,second]}).success).toBe(false);
 expect(cubeConfigSchema.safeParse({...cfg,settings:{mode:'step'},limitSeconds:120}).success).toBe(false);
 expect(cubeConfigSchema.safeParse({...cfg,participantIds:[first,second],settings:{mode:'step'}}).success).toBe(false);
 expect(cubeConfigSchema.safeParse({...cfg,participantIds:[first,second],settings:{mode:'step'},limitSeconds:120}).success).toBe(true);
 const rows=cubeStandings({format:'single',status:'completed',entrants:[{id:first,displayName:'Solo'}],settings:cubeSettingsSchema.parse({mode:'solo'}),rounds:[{index:1,initial:[],lanes:[{participantId:first,status:'solved',board:[],progress:54,moves:['R'],requests:1,invalidReplies:0,timeMs:1000}]}]});
 expect(rows[0]).toMatchObject({solved:1,bestMs:1000,rank:null});
});
test('solo prompt contains elapsed time instead of deadlines and full timeline retains idle intervals',()=>{
 const cube=cubeFromMoves(cubeScramble('solo-secret',1,2)),id='550e8400-e29b-41d4-a716-446655440000';
 const prompt=cubeSoloPrompt(cube,id,712345,Array(501).fill('U'),'Change strategy');
 expect(prompt).toContain('ELAPSED_MS: 712345');
 expect(prompt).toContain('TOTAL_APPLIED_MOVES: 501');
 expect(prompt).toContain('FACELETS: '+JSON.stringify(cubeFacelets(cube)));
 expect(prompt).not.toMatch(/REMAINING_MS|REMAINING_MOVES|REQUEST_DEADLINE_MS|solo-secret/);
 expect(cubeBatchLimit('solo')).toBe(80);
 expect(cubeElapsedMs({elapsedMs:610000,elapsedSince:1000},6000)).toBe(615000);
 expect(cubeElapsedMs({elapsedMs:610000},999999)).toBe(610000);
 const points=[{atMs:4000,moveCount:20},{atMs:12000,moveCount:40},{atMs:12000,moveCount:45},{atMs:900000,moveCount:501}];
 expect([0,3999,4000,11999,12000,899999,900000,999999].map(t=>cubeReplayMoveCount(points,t))).toEqual([0,0,20,20,45,45,501,501]);
 expect(cubeReplayMoveCount([],999999)).toBe(0);
});
