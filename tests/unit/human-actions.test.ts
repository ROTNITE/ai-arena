import { expect,test } from 'vitest';
import { actionRoute, advanceRoute, routesFor, routeOptions, playerBoard } from '../../apps/web/src/games/human-actions.js';
import { svgTargets } from '../../apps/web/src/games/HumanSvgTargets.js';
import { games,gameIds } from '../../packages/core/src/registry.js';

test('route selection distinguishes promotions and complete capture paths',()=>{
  const promotion=['q','r','b','n'].map(promotion=>({type:'move',from:'a7',to:'a8',promotion}));
  const routes=routesFor('chess',{schema:{},choices:promotion});
  let prefix=advanceRoute(routes,[],'a7');
  expect([...routeOptions(routes,prefix).targets]).toEqual(['a8']);
  prefix=advanceRoute(routes,prefix,'a8');
  expect(routeOptions(routes,prefix).exact).toEqual(promotion);
  const draughts=routesFor('draughts',{schema:{},choices:[{type:'move',path:['a1','c3','e5']}]});
  expect(routeOptions(draughts,['a1','c3']).exact).toEqual([]);
  expect([...routeOptions(draughts,['a1','c3']).targets]).toEqual(['e5']);
});

test('bounded Amazon actions map to complete three-cell routes',()=>{
  const routes=routesFor('amazons',{schema:{},bounds:{movesByFromAndTo:{3:{5:[4,7]}}}});
  expect(routes).toHaveLength(2);
  expect([...routeOptions(routes,['3','5']).targets]).toEqual(['4','7']);
  expect(routeOptions(routes,['3','5','7']).exact).toEqual([{type:'move',from:3,to:5,arrow:7}]);
});

test.each(gameIds)('human choices come from the %s engine and map to available board hit areas',game=>{
  const engine=games[game],state=engine.createInitialState({playerIds:['human','model'],seed:'human-input-fixture',config:{}});
  const actor=engine.getCurrentActor(state)!;
  const legal=engine.getHumanLegalActions(state,actor);
  const routes=routesFor(game,legal);
  for(const route of routes.slice(0,12))expect(()=>engine.validateAction(state,actor,route.action)).not.toThrow();
  if(['go','gomoku','hex','ultimate','pentago','quoridor','amazons','boxes','nim','kalah','quiz','shogi','xiangqi','tak','blokus'].includes(game)){
    const keys=new Set(svgTargets(game,engine.getPublicState(state)).map(target=>target.key));
    for(const {route} of routes)for(const key of route)expect(keys.has(key),game+' '+key).toBe(true);
  }
  expect(engine.getHumanLegalActions(state,actor==='human'?'model':'human').choices).toEqual([]);
});

test('human private projection does not add opponent hand or guesses',()=>{
  expect(playerBoard('holdem',{pot:20},1,{hand:['AS','KD']})).toEqual({pot:20,humanSeat:1,humanHand:['AS','KD']});
  expect(playerBoard('wordle',{round:2},0,{guesses:[{word:'crane',marks:[0,1,2,0,0]}]})).toMatchObject({wordHistory:[[{word:'crane'}],[]]});
  expect(actionRoute('tictactoe',{type:'place',cell:'B2'})).toEqual(['b2']);
});
