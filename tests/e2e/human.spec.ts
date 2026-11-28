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
  const submitted=await page.request.post('/api/v1/decisions/'+decision.id+'/submit',{data:{clientRequestId:crypto.randomUUID(),expectedRevision:1,rawResponse:raw}});
  expect(submitted.ok()).toBe(true);
  await page.reload();
  await expect(page.getByRole('heading',{name:/Ваш ход/})).toBeVisible();
  await expect(board.getByRole('button',{name:/^e4 ·/})).toBeVisible();
  await expect(board.getByRole('button',{name:/^e5 ·/})).toBeVisible();
});
