import { expect,test } from '@playwright/test';
import { createServer } from '../../apps/server/src/api.js';
import { openStore } from '../../apps/server/src/db/store.js';
import { ArenaDesktop } from '../../apps/server/src/transport/desktop.js';
import { fakeDesktop } from '../fixtures/arena-desktop-mock.js';

test('create a human chess match, select a board move and exchange a model response',async({page})=>{
  const opponent=(await page.request.post('/api/v1/participants',{data:{displayName:'Human E2E opponent',model:'Human E2E fixture'}})).json();
  const {id}=await opponent;
  await page.goto('/play?game=chess&opponent='+id);
  await page.getByLabel('Сторона').selectOption('0');
  await page.getByRole('button',{name:'Начать игру',exact:true}).click();
  await expect(page.getByRole('heading',{name:/Ваш ход/})).toBeVisible();
  const board=page.getByRole('group',{name:'Шахматная доска'});
  await board.getByRole('button',{name:/^e2 ·/}).click();
  await board.getByRole('button',{name:'e4',exact:true}).click();
  await expect(page.getByText('Выбрано: e2 → e4')).toBeVisible();
  await page.getByRole('button',{name:'Сделать ход',exact:true}).click();
  const matchId=page.url().split('/').at(-1)!;
  await expect.poll(async()=>{const r=await page.request.get('/api/v1/matches/'+matchId);return (await r.json()).session.revision;}).toBe(1);
  await expect(page.getByRole('textbox',{name:'Ответ модели'})).toBeVisible();
  const decision=(await (await page.request.get('/api/v1/matches/'+matchId+'/current-decision')).json());
  const raw='DECISION_ID: '+decision.id+'\nACTION: {"type":"move","from":"e7","to":"e5"}';
  await page.getByRole('textbox',{name:'Ответ модели'}).fill(raw);
  await page.getByRole('button',{name:'Проверить',exact:true}).click();
  await expect(page.getByRole('heading',{name:/Ваш ход/})).toBeVisible();
  await page.reload();
  await expect(page.getByRole('heading',{name:/Ваш ход/})).toBeVisible();
  await expect(board.getByRole('button',{name:/^e4 ·/})).toBeVisible();
  await expect(board.getByRole('button',{name:/^e5 ·/})).toBeVisible();
});


test('direct SVG board interaction selects a legal Gomoku cell',async({page})=>{
  const response=await page.request.post('/api/v1/participants',{data:{displayName:'Gomoku human test',model:'Gomoku fixture'}});
  const opponent=await response.json();
  await page.goto('/play?game=gomoku&opponent='+opponent.id);
  await page.getByLabel('Сторона').selectOption('0');
  await page.getByRole('button',{name:'Начать игру',exact:true}).click();
  await expect(page.getByRole('heading',{name:/Ваш ход/})).toBeVisible();
  await page.getByRole('button',{name:'Действие 0',exact:true}).click();
  await page.getByRole('button',{name:'Сделать ход',exact:true}).click();
  await expect(page.getByRole('textbox',{name:'Ответ модели'})).toBeVisible();
  const match=await (await page.request.get('/api/v1/matches/'+page.url().split('/').at(-1))).json();
  expect(match.session.board.board[0]).toBe(0);
  expect(match.session.revision).toBe(1);
});

test('manual-only model can play hidden games with explicit consent and a fleet editor',async({page})=>{
  const response=await page.request.post('/api/v1/participants',{data:{displayName:'Fleet human test',model:'Fleet fixture'}});
  const opponent=await response.json();
  await page.goto('/play?game=battleship&opponent='+opponent.id);
  await page.getByLabel('Сторона').selectOption('0');
  const consent=page.getByRole('checkbox',{name:/Разрешаю ручную передачу закрытого пакета/});
  await expect(consent).toBeVisible();
  await expect(page.getByRole('button',{name:'Начать игру',exact:true})).toBeDisabled();
  await consent.check();
  await page.getByRole('button',{name:'Начать игру',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Расставьте свой флот'})).toBeVisible();
  await page.getByRole('button',{name:'Выбрать расстановку',exact:true}).click();
  await page.getByRole('button',{name:'Сделать ход',exact:true}).click();
  await expect(page.getByRole('textbox',{name:'Ответ модели'})).toBeVisible();
  const match=await (await page.request.get('/api/v1/matches/'+page.url().split('/').at(-1))).json();
  expect(match.tournament.humanRelay).toBe(true);
  expect(match.humanPlay.privateState.fleet).toHaveLength(10);
});


test('personal Desktop duel synchronizes exact variants, starts automatically and plays both sides',async({page})=>{
  const mock=await fakeDesktop();
  const {app,arena,autoplay}=createServer({store:openStore(':memory:'),desktop:new ArenaDesktop(mock.port)});
  try{
    arena.saveParticipant({displayName:'Manual alternative',model:'Manual alternative'});
    arena.importChatProfiles(['api/openai/gpt-6-sol/medium']);
    const address=await app.listen({port:0,host:'127.0.0.1'});
    await page.goto(address+'/play?game=tictactoe');
    await expect(page.getByRole('button',{name:'Arena Desktop · 0',exact:true})).toHaveAttribute('aria-pressed','true');
    await page.getByRole('button',{name:'Синхронизировать модели',exact:true}).click();
    await expect(page.getByRole('button',{name:'Arena Desktop · 17',exact:true})).toHaveAttribute('aria-pressed','true');
    const select=page.getByRole('combobox',{name:'Соперник',exact:true});
    await expect(select.locator('option')).toHaveCount(18);
    const exactId='exact/deepseek-v4.1-flash-max';
    const opponent=arena.participants().find(p=>p.desktopModelId===exactId)!;
    const high=arena.participants().find(p=>p.desktopModelId==='exact/deepseek-v4.1-flash-high')!;
    await expect(select.locator('option').filter({hasText:exactId})).toHaveAttribute('value',opponent.id);
    await expect(select.locator('option').filter({hasText:high.desktopModelId!})).toHaveAttribute('value',high.id);
    await page.getByRole('button',{name:'Веб-чат / вручную · 1',exact:true}).click();
    await expect(select.locator('option')).toHaveCount(2);
    await expect(select.locator('option').last()).toContainText('Manual alternative');
    await page.getByRole('button',{name:'Официальный API · 1',exact:true}).click();
    await expect(select.locator('option')).toHaveCount(2);
    await page.getByRole('button',{name:'Arena Desktop · 17',exact:true}).click();
    await page.getByLabel('Поиск модели').fill('deepseek-v4.1-flash');
    await expect(select.locator('option')).toHaveCount(3);
    await select.selectOption(opponent.id);
    await expect(page.getByLabel('Effort',{exact:true})).toHaveValue('max');
    await expect(page.getByLabel('Effort',{exact:true})).toBeDisabled();
    await expect(page.getByRole('checkbox',{name:'Автоматически начать игру модели',exact:true})).toBeChecked();
    await page.getByLabel('Сторона').selectOption('0');
    await page.getByRole('button',{name:'Начать игру',exact:true}).click();
    await expect(page.getByRole('heading',{name:/Ваш ход/})).toBeVisible();
    const matchId=page.url().split('/').at(-1)!;
    await expect.poll(()=>autoplay.status(matchId)?.phase).toBe('human_turn');
    expect(arena.match(matchId).tournament.humanAutomatic).toBe(true);
    expect(mock.turns).toHaveLength(0);
    for(const [i,cell] of ['A1','A2','A3'].entries()){
      await page.getByRole('button',{name:'Поставить · cell: '+cell,exact:true}).click();
      await page.getByRole('button',{name:'Сделать ход',exact:true}).click();
      await expect.poll(()=>arena.match(matchId).session?.revision).toBe(i===2?5:i*2+2);
      await expect(page.getByRole('textbox',{name:'Ответ модели'})).toHaveCount(0);
      if(i<2)await expect(page.getByRole('heading',{name:/Ваш ход/})).toBeVisible();
    }
    await expect.poll(()=>autoplay.status(matchId)?.phase).toBe('completed');
    await expect(page.getByRole('link',{name:'Сыграть снова',exact:true})).toBeVisible();
    expect(mock.turns.map(t=>t.model_id)).toEqual([exactId,exactId]);
    expect(new Set(mock.turns.map(t=>t.chat_id)).size).toBe(1);
    expect(arena.match(matchId).result?.winnerId).toBe(arena.match(matchId).humanPlay?.actor);
    // The exact alternate variant is also available and can make the opening move.
    await page.goto(address+'/play?game=tictactoe');
    await select.selectOption(high.id);
    await page.getByLabel('Сторона').selectOption('1');
    await page.getByRole('button',{name:'Начать игру',exact:true}).click();
    await expect(page.getByRole('heading',{name:/Ваш ход/})).toBeVisible();
    const secondId=page.url().split('/').at(-1)!;
    await expect.poll(()=>arena.match(secondId).session?.revision).toBe(1);
    expect(mock.turns.at(-1)?.model_id).toBe(high.desktopModelId);
    expect(arena.match(secondId).humanPlay?.seat).toBe(1);
    expect(mock.turns.at(-1)?.chat_id).not.toBe(mock.turns[0].chat_id);
    await page.getByRole('button',{name:'Остановить автоигру',exact:true}).click();
    await expect(page.getByRole('heading',{name:'Партия на паузе'})).toBeVisible();
    await page.getByRole('button',{name:'Продолжить автоигру в новом чате',exact:true}).click();
    await expect(page.getByRole('heading',{name:/Ваш ход/})).toBeVisible();
    await page.getByRole('button',{name:'Поставить · cell: B1',exact:true}).click();
    await page.getByRole('button',{name:'Сделать ход',exact:true}).click();
    await expect.poll(()=>arena.match(secondId).session?.revision).toBe(3);
    expect(mock.turns.at(-1)?.model_id).toBe(high.desktopModelId);
    expect(arena.rankings()).toEqual([]);
  }finally{await page.close();await app.close();await mock.close();}
});

test('cached Desktop profile cannot silently start manual play without the bridge',async({page})=>{
  const {app,arena}=createServer({store:openStore(':memory:')});
  try{
    const opponentId=arena.importDesktopModels([{id:'exact/cached-model-high',name:'Cached model high'}]).ids[0];
    const address=await app.listen({port:0,host:'127.0.0.1'});
    await page.goto(address+'/play?game=tictactoe');
    await expect(page.getByRole('button',{name:'Arena Desktop · 1',exact:true})).toHaveAttribute('aria-pressed','true');
    await page.getByRole('combobox',{name:'Соперник',exact:true}).selectOption(opponentId);
    await expect(page.getByRole('checkbox',{name:'Автоматически начать игру модели',exact:true})).toBeChecked();
    await expect(page.getByText('Подключение Arena Desktop не настроено. Запустите AI Arena через scripts/windows-desktop.ps1 с портом клиента.',{exact:true})).toBeVisible();
    await expect(page.getByRole('button',{name:'Начать игру',exact:true})).toBeDisabled();
    expect(arena.matchList()).toHaveLength(0);
    await page.getByRole('checkbox',{name:'Автоматически начать игру модели',exact:true}).uncheck();
    await page.getByLabel('Сторона').selectOption('1');
    await page.getByRole('button',{name:'Начать игру',exact:true}).click();
    await expect(page.getByRole('textbox',{name:'Ответ модели'})).toBeVisible();
    const match=arena.match(page.url().split('/').at(-1)!);
    expect(match.tournament.humanAutomatic).toBeUndefined();
  }finally{await page.close();await app.close();}
});
