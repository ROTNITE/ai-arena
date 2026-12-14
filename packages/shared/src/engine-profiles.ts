import type {GameId} from '../../core/src/game.js';
export const engineLevels=[
  {name:'Новичок',skill:0,depth:1,nodes:300,ms:60,mistake:0.85},
  {name:'Ученик',skill:0,depth:2,nodes:800,ms:90,mistake:0.52},
  {name:'Любитель',skill:2,depth:3,nodes:2000,ms:150,mistake:0.25},
  {name:'Продвинутый',skill:5,depth:4,nodes:6000,ms:250,mistake:0.10},
  {name:'Клубный игрок',skill:9,depth:5,nodes:16000,ms:400,mistake:0.03},
  {name:'Эксперт',skill:13,depth:7,nodes:45000,ms:650,mistake:0},
  {name:'Мастер',skill:17,depth:9,nodes:120000,ms:1000,mistake:0},
  {name:'Максимум',skill:20,depth:13,nodes:350000,ms:1800,mistake:0},
] as const;
export type EngineGame='chess'|'draughts';
export const engineProfiles=(['chess','draughts'] as const).flatMap(game=>engineLevels.map((level,index)=>({
  ...level,game,level:index+1,id:'local/'+game+'/v1/'+(index+1),
  engine:game==='chess'?'Stockfish':'Arena Russian Draughts',
  title:(game==='chess'?'Stockfish':'Русские шашки')+' · '+(index+1)+'/8 '+level.name,
})));
export type EngineProfile=typeof engineProfiles[number];
export const engineProfile=(person?:{engineId?:string})=>engineProfiles.find(p=>p.id===person?.engineId);
export const engineSupports=(person:{engineId?:string},game:GameId)=>!person.engineId||engineProfile(person)?.game===game;
