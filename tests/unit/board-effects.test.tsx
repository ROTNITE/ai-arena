import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import { Board, initialFen } from '../../apps/web/src/games/Board.js';
import type { GameId } from '../../packages/core/src/game.js';

function render(game: GameId, state: Record<string,unknown>, action: Record<string,unknown>, previous?: Record<string,unknown>, won?: boolean) {
  return renderToStaticMarkup(<Board game={game} state={state} previous={previous} effect={{sequence:2,actorSeat:0,actions:[action],won}}/>);
}
test('chess highlights a capture and arrives by translation without changing a move',()=>{
  const html=render('chess',{fen:initialFen,lastMove:{from:'a2',to:'a7'}},{type:'move',from:'a2',to:'a7',san:'Rxa7'});
  expect(html).toContain('capture-fx');
  expect(html).toContain('piece-wrap arrived');
});
test('chess animates both chessmen on castling',()=>{
  const html=render('chess',{fen:'rnbqkb1r/pppppppp/5n2/8/4P3/5N2/PPPP1PPP/RNBQ1RK1 b kq - 0 1',
    lastMove:{from:'e1',to:'g1'}},{type:'move',from:'e1',to:'g1',san:'O-O'});
  expect(html.match(/piece-wrap arrived/g)).toHaveLength(2);
});
test('board mode effects remain tied to squares, paths and changed cells',()=>{
  expect(render('connect4',{board:[0,...Array(41).fill(null)],width:7,height:6},{type:'drop',index:0})).toContain('disc-land');
  expect(render('tictactoe',{board:[0,0,0,1,1,null,null,null,null],width:3,height:3},{type:'place',index:2},undefined,true)).toContain('win-stroke');
  const oldBoard=Array(64).fill(null);
  oldBoard[1]=1;
  const newBoard=[0,0,...oldBoard.slice(2)];
  const reversi=render('reversi',{board:newBoard,width:8,height:8},{type:'place',index:0},{board:oldBoard});
  expect(reversi).toContain('disc-flip');
  expect(reversi).toContain('disc-land');
  const checkersBoard=Array(64).fill(null);
  checkersBoard[63]={seat:0,king:true};
  const draughts=render('draughts',{board:checkersBoard,width:8,height:8},{type:'move',path:['f6','h8'],promotion:true,captured:[54]});
  expect(draughts).toMatch(/capture-fx/);
  expect(draughts).toMatch(/crown-fx/);
});
test('radar shot animation and card effects only reveal the public action',()=>{
  expect(render('battleship',{radars:[{A1:'SUNK'},{}]},{type:'fire',cell:'A1',outcome:'SUNK'})).toContain('radar-fx shot-sunk');
  const poker=render('holdem',{street:'flop',board:['AS','7H','5S'],hand:1,stacks:[1980,1980],pot:40},
    {type:'REVEAL',cards:['AS','7H','5S']});
  expect(poker.match(/deal-in/g)).toHaveLength(3);
  expect(poker).toContain('Закрытая карта');
  const durak=render('durak',{phase:'THROW_IN',table:[{attack:'6S',defense:'7S'}],handSizes:[5,5],deckSize:24},
    {type:'defend',defenseCard:'7S'});
  expect(durak).toContain('defend-in');
});
