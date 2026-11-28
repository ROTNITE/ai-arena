import type { GameId, LegalActionSpec } from '../../../../packages/core/src/game.js';

export type Action = Record<string, unknown>;
export type BoardInput = { targets: ReadonlySet<string>; selected: readonly string[]; onCell: (key:string)=>void };
export type RoutedAction = { action:Action; route:string[] };
const object = (value:unknown):value is Action => !!value && typeof value==='object' && !Array.isArray(value);
const cell = (value:unknown) => typeof value==='number'||typeof value==='string'?String(value):undefined;
export function humanChoices(game:GameId, legal:LegalActionSpec):Action[] {
  const choices=(legal.choices??[]).filter(object);
  if(game!=='amazons'||choices.length) return choices;
  const moves=legal.bounds?.movesByFromAndTo;
  if(!object(moves))return [];
  return Object.entries(moves).flatMap(([from,targets])=>object(targets)?Object.entries(targets).flatMap(([to,arrows])=>
    Array.isArray(arrows)?arrows.map(arrow=>({type:'move',from:Number(from),to:Number(to),arrow:Number(arrow)})):[]):[]);
}
export function actionRoute(game:GameId, action:Action):string[] {
  const a=action, type=String(a.type);
  if(game==='connect4'&&type==='drop')return ['column:'+a.column];
  if(game==='battleship'&&type==='fire')return ['fire:'+a.cell];
  if(game==='nim'&&type==='take')return ['heap:'+a.heap];
  if(game==='kalah'&&type==='sow')return ['pit:'+a.pit];
  if(game==='boxes'&&type==='edge')return ['edge:'+a.index];
  if(game==='quiz'&&type==='answer')return ['answer:'+a.index];
  if(game==='quoridor'&&type==='wall')return ['wall:'+a.index+':'+a.direction];
  if(game==='draughts'&&Array.isArray(a.path))return a.path.map(String);
  if(type==='move'&&cell(a.from)!==undefined&&cell(a.to)!==undefined)return [String(a.from),String(a.to),...(a.arrow===undefined?[]:[String(a.arrow)])];
  if(type==='move'&&cell(a.index)!==undefined)return [String(a.index)];
  if(type==='spread'&&game==='tak')return [String(a.from)];
  if(type==='drop'&&game==='shogi')return [String(a.to)];
  if(type==='place'&&cell(a.cell)!==undefined)return [String(a.cell).toLowerCase()];
  if(type==='place'&&cell(a.index)!==undefined)return [String(a.index)];
  return [];
}
export function routesFor(game:GameId,legal:LegalActionSpec):RoutedAction[] {
  return humanChoices(game,legal).map(action=>({action,route:actionRoute(game,action)})).filter(r=>r.route.length);
}
export function matchesPrefix(routes:RoutedAction[],prefix:string[]) {
  return routes.filter(r=>prefix.length<=r.route.length&&prefix.every((v,i)=>v===r.route[i]));
}
export function routeOptions(routes:RoutedAction[],prefix:string[]) {
  const matching=matchesPrefix(routes,prefix);
  return {targets:new Set(matching.flatMap(r=>r.route.length>prefix.length?[r.route[prefix.length]]:[])),
    exact:matching.filter(r=>r.route.length===prefix.length).map(r=>r.action)};
}
export function advanceRoute(routes:RoutedAction[],prefix:string[],key:string):string[] {
  if(routeOptions(routes,prefix).targets.has(key))return [...prefix,key];
  if(routeOptions(routes,[]).targets.has(key))return [key];
  return prefix;
}
// Merge only the current human's private projection into the public board.
export function playerBoard(game:GameId,board:Action,seat:0|1,privateState?:Action):Action {
  if(!privateState)return board;
  board={...board,humanSeat:seat};
  const pair=(value:unknown)=>seat===0?[value,null]:[null,value];
  if(game==='stratego'&&Array.isArray(privateState.ownBoard))return {...board,board:privateState.ownBoard};
  if(game==='tiles2048')return {...board,boards:pair(privateState.board),score:pair(privateState.score)};
  if(game==='sokoban')return {...board,boards:pair(privateState)};
  if(game==='wordle')return {...board,wordHistory:seat===0?[privateState.guesses,[]]:[[],privateState.guesses]};
  if(game==='bulls'||game==='mastermind')return {...board,history:seat===0?[privateState.guesses,[]]:[[],privateState.guesses]};
  if(game==='battleship')return {...board,humanSeat:seat,humanFleet:privateState.fleet};
  if(game==='durak'||game==='holdem')return {...board,humanSeat:seat,humanHand:privateState.hand};
  return board;
}
