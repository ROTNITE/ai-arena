import type { GameId, GameState, LegalActionSpec } from '../../packages/core/src/game.js';
// Deterministic smoke-test policies; never used by the application or real model decisions.
export function extendedSmokeAction(game:GameId,state:GameState,legal:LegalActionSpec,revision:number):unknown|undefined {
  const choices=legal.choices as {type:string;index?:number}[]|undefined;
  if(game==='stratego'&&revision<2)return {type:'setup',ranks:[1,1,8,5,4,4,4,3,2,1,1,6].flatMap((n,rank)=>Array(n).fill(rank))};
  if(game==='bulls'||game==='mastermind'){
    const n=Math.floor(revision/2);const candidates=game==='bulls'?['0123','4567','8901','2345','6789','0134','1256','2378','3490','5601','6723','8945']:['1111','2222','3333','4444','5555','6666','1234','2345','3456','4561','5612','6123'];return {type:'guess',guess:candidates[n]};
  }
  if(game==='wordle')return {type:'guess',word:['crane','plant','brick','ocean','sword','light'][Math.floor(revision/2)]};
  if(game==='sudoku')return {type:'solve',board:Array(81).fill(1)};
  if(game==='nonogram')return {type:'solve',board:Array(49).fill(0)};
  if(game==='go'&&revision>=30)return {type:'pass'};
  if(game==='quoridor'){
    const moves=choices?.filter(a=>a.type==='move')??[];const sorted=[...moves].sort((a,b)=>(state.turn===0?-1:1)*(Math.floor(a.index!/9)-Math.floor(b.index!/9)));return sorted[0];
  }
  if(game==='amazons'&&!choices){const moves=legal.bounds?.movesByFromAndTo as Record<string,Record<string,number[]>>;const from=Object.keys(moves)[0],to=Object.keys(moves[from])[0];return {type:'move',from:Number(from),to:Number(to),arrow:moves[from][to][0]};}
  return undefined;
}
