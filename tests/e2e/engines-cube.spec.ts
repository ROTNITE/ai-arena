import {expect,test} from '@playwright/test';
import {readFile} from 'node:fs/promises';
import {createServer} from '../../apps/server/src/api.js';
import {openStore} from '../../apps/server/src/db/store.js';
import {ArenaDesktop} from '../../apps/server/src/transport/desktop.js';
import {fakeDesktop,done,event,decisionId} from '../fixtures/arena-desktop-mock.js';
import {cubeScramble} from '../../packages/core/src/cube-race.js';
import {inverse} from '../../packages/core/src/cubic-engine.js';
test('choose the eight Russian draughts levels, play an engine locally and keep board interaction in fullscreen',async({page})=>{
 await page.goto('/play?game=draughts');
 await page.getByRole('button',{name:'Добавить 8 уровней · Шашки'}).click();
 const opponent=page.getByLabel('Соперник',{exact:true});
 await expect(opponent.locator('option')).toHaveCount(9);
 await expect(opponent.locator('option').nth(1)).toContainText('1/8 Новичок');
 await expect(opponent.locator('option').nth(8)).toContainText('8/8 Максимум');
 await opponent.selectOption({label:await opponent.locator('option').nth(3).textContent()??''});
 await page.getByLabel('Сторона').selectOption('0');
 await page.getByRole('button',{name:'Начать игру',exact:true}).click();
 await expect(page.getByRole('heading',{name:/Ваш ход/})).toBeVisible();
 await page.getByRole('button',{name:'Доска на весь экран',exact:true}).click();
 const focus=page.locator('.board-focus.focused');await expect(focus).toBeVisible();
 const board=focus.getByRole('group',{name:'Игровое поле'});
 const bounds=await board.boundingBox();expect(bounds?.width??0).toBeGreaterThan(400);
 await board.getByRole('button',{name:'Клетка a3',exact:true}).click();
 await board.getByRole('button',{name:'Клетка b4',exact:true}).click();
 await focus.getByRole('button',{name:'Сделать ход',exact:true}).click();
 const id=page.url().split('/').at(-1)!;
 await expect.poll(async()=>{const r=await page.request.get('/api/v1/matches/'+id);return (await r.json()).session.revision},{timeout:10000}).toBe(2);
 await expect(focus).toBeVisible();
 await focus.getByRole('button',{name:'Выйти из полноэкранного режима'}).click();
 await expect(focus).toHaveCount(0);
 await expect(page.getByRole('heading',{name:/Ваш ход/})).toBeVisible();
});
test('create a three-model cube race from UI, view real CUBIC mesh, ranks, history and replay',async({page})=>{
 const seed='browser-cube-fixture',moves=cubeScramble(seed,1,2).toReversed().map(inverse);
 const mock=await fakeDesktop((res,send)=>done(res,send,'DECISION_ID: '+decisionId(send)+'\nACTION: '+JSON.stringify({moves})));
 const ctx=createServer({store:openStore(':memory:'),desktop:new ArenaDesktop(mock.port)});
 try{
  await ctx.autoplay.sync();
  const address=await ctx.app.listen({port:0,host:'127.0.0.1'});
  await page.goto(address+'/cube-races');
  await page.getByLabel('Участников одновременно').selectOption('3');
  await expect(page.getByLabel('Сложность кубика').locator('option')).toHaveCount(8);
  await expect(page.getByLabel('Сложность кубика')).toHaveValue('2');
  await expect(page.getByLabel('Параллельных запросов')).toHaveValue('2');
  await expect(page.getByLabel('Интервал отправки Desktop')).toHaveValue('3000');
  await page.getByLabel('Интервал отправки Desktop').selectOption('500');
  await page.getByLabel('Дисциплина',{exact:true}).selectOption('fewest');
  await expect(page.getByLabel('Формат',{exact:true})).toBeDisabled();
  await page.getByLabel('Дисциплина',{exact:true}).selectOption('step');
  await page.getByLabel('Формат',{exact:true}).selectOption('single');
  await page.getByLabel('Seed (необязательно)').fill(seed);
  for(let i=0;i<3;i++)await page.locator('.cube-roster-item input').nth(i).check();
  await expect(page.getByRole('button',{name:'Создать гонку'})).toBeEnabled();
  await page.getByRole('button',{name:'Создать гонку'}).click();
  await page.getByRole('button',{name:'Запустить гонку'}).click();
  const id=page.url().split('/').at(-1)!;
  await expect.poll(()=>ctx.cubeRaces.get(id).status,{timeout:10000}).toBe('completed');
  await expect(page.getByRole('heading',{name:'Итоговый протокол'})).toBeVisible();
  await expect(page.locator('canvas.cube-canvas')).toHaveCount(3);
  await expect(page.locator('.lane-solved')).toHaveCount(3);
  const canvas=page.locator('canvas.cube-canvas').first();
  await expect.poll(()=>canvas.evaluate(c=>{const cv=c as HTMLCanvasElement;const pixels=cv.getContext('2d')!.getImageData(0,0,cv.width,cv.height).data;let n=0;for(let i=3;i<pixels.length;i+=4)if(pixels[i]>0)n++;return n})).toBeGreaterThan(100);
  await page.locator('.cube-lane').first().getByRole('button',{name:'Доска на весь экран'}).click();
  await expect(page.locator('.board-focus.focused')).toBeVisible();
  await page.locator('.board-focus.focused').getByRole('button',{name:'Выйти из полноэкранного режима'}).click();
  await page.reload();await expect(page.getByRole('heading',{name:'Итоговый протокол'})).toBeVisible();
  await expect(page.getByRole('slider')).toHaveCount(3);
  await page.getByRole('link',{name:'Все гонки'}).click();await expect(page.locator('.cube-history-list a')).toHaveCount(1);
 }finally{await page.close();await ctx.app.close();await mock.close()}
});

test('saved account limit leaves draft intact; availability recheck uses telemetry, then enables normal start',async({page})=>{
 const seed='browser-cooldown',moves=cubeScramble(seed,1,2).toReversed().map(inverse);
 let limited=true;
 const mock=await fakeDesktop((res,send)=>{
  if(limited){event(res,{type:'error',code:'rate_limit',message:'Arena is rate-limiting this account',wait:1980});res.end();return}
  done(res,send,'DECISION_ID: '+decisionId(send)+'\nMOVES: '+moves.join(' '));
 });
 const ctx=createServer({store:openStore(':memory:'),desktop:new ArenaDesktop(mock.port)});
 try{
  const p=await ctx.autoplay.sync(),cfg={title:'Cooldown',participantIds:p.ids.slice(0,2),format:'single',seed,settings:{difficulty:2,mode:'step',parallel:1,pacingMs:500}};
  const first=ctx.cubeRaces.create(cfg);ctx.cubeRaces.start(first.id);
  await expect.poll(()=>ctx.cubeRaces.get(first.id).status,{timeout:8000}).toBe('interrupted');
  const draft=ctx.cubeRaces.create(cfg),address=await ctx.app.listen({port:0,host:'127.0.0.1'});
  await page.goto(address+'/cube-races/'+draft.id);
  await expect(page.getByText('Сохранённый лимит Arena Desktop',{exact:true})).toBeVisible();
  const start=page.getByRole('button',{name:'Запустить гонку'}),check=page.getByRole('button',{name:'Перепроверить доступность Arena Desktop'});
  await expect(start).toBeDisabled();expect(mock.turns).toHaveLength(1);
  await check.click();await expect(start).toBeDisabled();expect(mock.turns).toHaveLength(1);
  const entry={ts:Date.now()/1000,remaining:10,reset:Math.floor(Date.now()/1000)+1800};
  mock.setUsage({current_account:'test-account',live:{'test-account':{...entry,bucket:'evaluation',modality:'chat'}},buckets:{'test-account':{evaluation:entry}},events:[]});
  limited=false;await check.click();await expect(start).toBeEnabled();expect(mock.turns).toHaveLength(1);
  await start.click();await expect(page.getByRole('heading',{name:'Итоговый протокол'})).toBeVisible();
  expect(mock.turns).toHaveLength(3);await expect(page.locator('.lane-solved')).toHaveCount(2);
 }finally{await page.close();await ctx.app.close();await mock.close()}
});

test('single model unlimited UI records the whole attempt and fullscreen timer and position are independently hideable',async({page})=>{
 test.setTimeout(45000);
 const seed='browser-solo-recording',moves=cubeScramble(seed,1,2).toReversed().map(inverse);
 let finish:(()=>void)|undefined;
 const mock=await fakeDesktop((res,send)=>{finish=()=>done(res,send,'DECISION_ID: '+decisionId(send)+'\nMOVES: '+moves.join(' '))});
 const ctx=createServer({store:openStore(':memory:'),desktop:new ArenaDesktop(mock.port)});
 try{
  await ctx.autoplay.sync();
  const address=await ctx.app.listen({port:0,host:'127.0.0.1'});
  await page.goto(address+'/cube-races');
  await page.getByLabel('Участников одновременно').selectOption('1');
  await expect(page.getByLabel('Дисциплина',{exact:true})).toHaveValue('solo');
  await expect(page.getByLabel('Формат',{exact:true})).toBeDisabled();
  await expect(page.getByLabel('Дедлайн одного запроса')).toHaveCount(0);
  await expect(page.getByLabel('Активное время сборки, с')).toHaveCount(0);
  await page.getByLabel('Seed (необязательно)').fill(seed);
  await page.locator('.cube-roster-item input').first().check();
  await page.getByRole('button',{name:'Создать сборку',exact:true}).click();
  await page.getByRole('button',{name:'Запустить сборку',exact:true}).click();
  await expect.poll(()=>mock.turns.length,{timeout:8000}).toBe(1);
  await page.getByRole('button',{name:'Доска на весь экран'}).click();
  const focus=page.locator('.board-focus.focused'),clock=focus.locator('.cube-focus-clock');
  await expect(focus).toBeVisible();await expect(clock).toBeVisible();
  await expect(focus.getByLabel('Позиция кубика',{exact:true})).toBeVisible();
  const before=await clock.textContent();
  await expect.poll(()=>clock.textContent()).not.toBe(before);
  await focus.getByRole('button',{name:'Скрыть время'}).click();
  await expect(clock).toHaveCount(0);
  await expect(focus.locator('.cube-net')).toBeVisible();
  await focus.getByRole('button',{name:'Скрыть позицию'}).click();
  await expect(focus.locator('.cube-net')).toBeHidden();
  await expect(focus.getByLabel('Позиция кубика',{exact:true})).toHaveCount(0);
  await expect(focus.locator('canvas')).toBeVisible();
  await focus.getByRole('button',{name:'Показать время'}).click();
  await expect(clock).toBeVisible();
  await focus.getByRole('button',{name:'Показать позицию'}).click();
  await expect(focus.locator('.cube-net')).toBeVisible();
  finish!();
  const id=page.url().split('/').at(-1)!;
  await expect.poll(()=>ctx.cubeRaces.get(id).status,{timeout:8000}).toBe('completed');
  await expect(focus.locator('.cube-focus-hud')).toContainText('54/54');
  await focus.getByRole('button',{name:'Выйти из полноэкранного режима'}).click();
  await expect(page.getByRole('heading',{name:'Результат одиночной сборки'})).toBeVisible();
  await expect(page.getByText(/Запись в реальном времени/)).toBeVisible();
  const slider=page.getByRole('slider',{name:'Время записи'});
  await slider.focus();await slider.press('Home');await expect(slider).toHaveValue('0');
  await page.getByRole('button',{name:'Воспроизвести запись 1×',exact:true}).click();
  const duration=ctx.cubeRaces.get(id).rounds[0].lanes[0].elapsedMs!;
  await expect.poll(async()=>Number(await slider.inputValue()),{timeout:duration+4000}).toBe(duration);
  await page.reload();await expect(page.getByText(/Запись в реальном времени/)).toBeVisible();
  await expect(page.getByRole('slider',{name:'Время записи'})).toHaveValue(String(duration));
 }finally{await page.close();await ctx.app.close();await mock.close()}
});

test('solo WebM export retains the recorded duration and produces an actual video file',async({page})=>{
 test.setTimeout(30000);
 const seed='browser-solo-webm',moves=cubeScramble(seed,1,2).toReversed().map(inverse);
 const mock=await fakeDesktop((res,send)=>setTimeout(()=>done(res,send,'DECISION_ID: '+decisionId(send)+'\nMOVES: '+moves.join(' ')),850));
 const ctx=createServer({store:openStore(':memory:'),desktop:new ArenaDesktop(mock.port)});
 try{
  const p=await ctx.autoplay.sync(),race=ctx.cubeRaces.create({title:'WebM',participantIds:p.ids.slice(0,1),format:'single',seed,settings:{mode:'solo',difficulty:2,parallel:1,pacingMs:500}});
  ctx.cubeRaces.start(race.id);
  await expect.poll(()=>ctx.cubeRaces.get(race.id).status,{timeout:8000}).toBe('completed');
  const duration=ctx.cubeRaces.get(race.id).rounds[0].lanes[0].elapsedMs!;
  const address=await ctx.app.listen({port:0,host:'127.0.0.1'});
  await page.goto(address+'/cube-races/'+race.id);
  const supported=await page.evaluate(()=>typeof MediaRecorder!=='undefined'&&typeof HTMLCanvasElement.prototype.captureStream==='function'&&['video/webm;codecs=vp9','video/webm;codecs=vp8','video/webm'].some(type=>MediaRecorder.isTypeSupported(type)));
  test.skip(!supported,'Chromium does not expose a WebM recorder');
  const pending=page.waitForEvent('download',{timeout:12000});
  await page.getByRole('button',{name:'Экспорт WebM 1×'}).click();
  const file=await pending;expect(file.suggestedFilename()).toMatch(/\.webm$/);
  const bytes=await readFile((await file.path())!);
  expect(bytes.length).toBeGreaterThan(1000);expect(bytes.subarray(0,4).toString('hex')).toBe('1a45dfa3');
  const metadata=await page.evaluate(async(base64)=>{
   const video=document.createElement('video'),url=URL.createObjectURL(new Blob([Uint8Array.from(atob(base64),c=>c.charCodeAt(0))],{type:'video/webm'}));
   try{await new Promise<void>((resolve,reject)=>{video.onloadedmetadata=()=>resolve();video.onerror=()=>reject(Error('Invalid WebM'));video.src=url});
    return {duration:video.duration,width:video.videoWidth,height:video.videoHeight};
   }finally{video.removeAttribute('src');video.load();URL.revokeObjectURL(url)}
  },bytes.toString('base64'));
  expect(metadata).toMatchObject({width:1920,height:1080});expect(Math.abs(metadata.duration-duration/1000)).toBeLessThan(0.25);
 }finally{await page.close();await ctx.app.close();await mock.close()}
});
