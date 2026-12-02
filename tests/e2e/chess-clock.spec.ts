import { expect,test } from '@playwright/test';
import { createServer } from '../../apps/server/src/api.js';
import { openStore } from '../../apps/server/src/db/store.js';
import { ArenaDesktop } from '../../apps/server/src/transport/desktop.js';
import { fakeDesktop,done,decisionId } from '../fixtures/arena-desktop-mock.js';

test('manual chess duel shows selected time, refreshes the copied clock packet and captured pieces',async({page})=>{
  const opponent=await (await page.request.post('/api/v1/participants',{data:{displayName:'Clock manual',model:'Clock manual'}})).json();
  await page.goto('/play?game=chess&opponent='+opponent.id+'&chessTime=blitz-3-2');
  await expect(page.getByLabel('Шахматный контроль времени')).toHaveValue('blitz-3-2');
  await page.getByLabel('Сторона').selectOption('0');
  await page.getByRole('button',{name:'Начать игру',exact:true}).click();
  await expect(page.getByRole('button',{name:'Запустить шахматные часы'})).toBeVisible();
  await page.getByRole('button',{name:'Запустить шахматные часы'}).click();
  const id=page.url().split('/').at(-1)!;
  const board=page.getByRole('group',{name:'Шахматная доска'});
  const play=async(from:string,to:string)=>{
    await board.getByRole('button',{name:new RegExp('^'+from+' ·')}).click();
    await board.getByRole('button',{name:new RegExp('^'+to+'(?: ·|$)')}).click();
    await page.getByRole('button',{name:'Сделать ход',exact:true}).click();
  };
  const opponentMove=async(from:string,to:string)=>{
    await expect(page.getByRole('textbox',{name:'Ответ модели'})).toBeVisible();
    await page.getByRole('button',{name:'Скопировать запрос'}).click();
    const d=await (await page.request.get('/api/v1/matches/'+id+'/current-decision')).json();
    expect(d.packet.text).toContain('RECOMMENDED_MOVE_BUDGET_MS:');
    expect(d.packet.text).toContain('РЕЖИМ: Блиц');
    await page.getByRole('textbox',{name:'Ответ модели'}).fill('DECISION_ID: '+d.id+'\nACTION: '+JSON.stringify({type:'move',from,to}));
    await page.getByRole('button',{name:'Проверить',exact:true}).click();
  };
  await play('e2','e4');await opponentMove('d7','d5');
  await expect(page.getByRole('heading',{name:/Ваш ход/})).toBeVisible();
  await play('e4','d5');await opponentMove('d8','d5');
  await expect(page.getByRole('heading',{name:/Ваш ход/})).toBeVisible();
  await expect(page.locator('[aria-label="Взято белыми"] .captured-piece')).toHaveCount(1);
  await expect(page.locator('[aria-label="Взято чёрными"] .captured-piece')).toHaveCount(1);
  await expect(page.getByLabel('Белые: время')).toBeVisible();
  await expect(page.getByLabel('Чёрные: время')).toBeVisible();
  const match=await(await page.request.get('/api/v1/matches/'+id)).json();
  expect(match.session.captured).toEqual([['p'],['P']]);
  expect(match.session.chessClock.control).toMatchObject({baseSeconds:180,incrementSeconds:2});
});
test('Arena Desktop automatically starts chess clocks and sends the live prompt',async({page})=>{
  const mock=await fakeDesktop((res,send)=>done(res,send,'DECISION_ID: '+decisionId(send)+'\nACTION: {"type":"move","from":"e7","to":"e5"}'));
  const {app,arena,autoplay}=createServer({store:openStore(':memory:'),desktop:new ArenaDesktop(mock.port)});
  try{
    const opponentId=(await autoplay.sync()).ids[0];
    const address=await app.listen({port:0,host:'127.0.0.1'});
    await page.goto(address+'/play?game=chess&opponent='+opponentId+'&chessTime=rapid-15-10');
    await expect(page.getByLabel('Шахматный контроль времени')).toHaveValue('rapid-15-10');
    await page.getByLabel('Сторона').selectOption('0');
    await page.getByRole('button',{name:'Начать игру',exact:true}).click();
    await expect(page.getByRole('heading',{name:/Ваш ход/})).toBeVisible();
    const id=page.url().split('/').at(-1)!;
    expect(arena.match(id).session?.chessClock?.running).toBe(true);
    const board=page.getByRole('group',{name:'Шахматная доска'});
    await board.getByRole('button',{name:/^e2 ·/}).click();
    await board.getByRole('button',{name:'e4',exact:true}).click();
    await page.getByRole('button',{name:'Сделать ход',exact:true}).click();
    await expect.poll(()=>arena.match(id).session?.revision).toBe(2);
    await expect(page.getByRole('heading',{name:/Ваш ход/})).toBeVisible();
    await expect(page.getByRole('textbox',{name:'Ответ модели'})).toHaveCount(0);
    expect(mock.turns[0].message).toContain('РЕЖИМ: Рапид');
    expect(mock.turns[0].message).toContain('TRANSPORT: AUTOMATIC');
    expect(mock.turns[0].message).toContain('INCREMENT_MS: 10000');
  }finally{await page.close();await app.close();await mock.close();}
});
