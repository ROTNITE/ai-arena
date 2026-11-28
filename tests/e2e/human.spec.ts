import { expect,test } from '@playwright/test';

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
