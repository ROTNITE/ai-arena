import { expect, test, type Page } from '@playwright/test';
import { access, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { unzipSync } from 'fflate';

async function fillResponse(page: Page, raw: string) {
  const matchId = page.url().split('/').at(-1);
  const response = await page.request.get('/api/v1/matches/' + matchId + '/current-decision');
  expect(response.ok()).toBe(true);
  const decision = await response.json();
  await page.getByRole('textbox', { name: 'Ответ модели' }).fill('DECISION_ID: ' + decision.id + '\n' + raw);
}

test('from empty dashboard to chess match, correction, pause and WebM', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const external: string[] = [];
  await context.route(/^https?:\/\//, route => {
    if (new URL(route.request().url()).hostname === '127.0.0.1') return route.continue();
    external.push(new URL(route.request().url()).hostname);
    return route.abort();
  });
  await page.goto('/dashboard');
  await expect(page.getByRole('heading', { name: 'Панель арены' })).toBeVisible();
  await expect(page.getByText('Арена готова к первому турниру')).toBeVisible();
  await page.getByRole('link', { name: 'Добавить ИИ' }).click();
  await expect(page.locator('.person-card')).toHaveCount(35);
  await page.getByLabel('Поиск участников').fill('GPT-6 Luna');
  await expect(page.locator('.person-card').filter({ has: page.getByRole('heading', { name: 'GPT-6 Luna', exact: true }) })).toHaveCount(1);
  await expect(page.getByLabel('Фильтр по площадке')).toHaveCount(0);
  await page.getByLabel('Поиск участников').clear();
  for (const name of ['Aurora', 'Meridian']) {
    await page.getByRole('button', { name: 'Добавить ИИ' }).click();
    await page.getByLabel('Имя участника').fill(name);
    await expect(page.getByRole('textbox', { name: 'Провайдер', exact: true })).toHaveCount(0);
    await page.getByLabel('Название модели').fill(name + ' Model');
    await page.getByLabel('Версия модели').fill('v1');
    await page.getByRole('button', { name: 'Сохранить' }).click();
    await expect(page.getByRole('heading', { name })).toBeVisible();
  }
  await page.getByRole('link', { name: 'Турнир', exact: true }).click();
  await page.getByLabel('Название турнира').fill('Шахматный тест');
  await page.getByRole('button', { name: 'К выбору участников' }).click();
  await expect(page.getByRole('heading', { name: 'Выбор участников · 0/32' })).toBeVisible();
  await page.getByLabel('Поиск моделей для турнира').fill('mimo');
  await page.getByRole('button', { name: 'Выбрать все из фильтра (до 32)' }).click();
  await expect(page.getByRole('heading', { name: 'Выбор участников · 2/32' })).toBeVisible();
  await page.getByRole('button', { name: 'Снять всё' }).click();
  await page.getByLabel('Поиск моделей для турнира').clear();
  await page.getByRole('checkbox', { name: 'Aurora' }).check();
  await page.getByRole('checkbox', { name: 'Meridian' }).check();
  await page.getByLabel('Effort для Aurora').selectOption('max');
  await expect(page.getByLabel('Effort для Meridian')).toHaveValue('auto');
  await page.getByRole('button', { name: 'Поднять Meridian' }).click();
  await expect(page.locator('.roster-row').first()).toContainText('Meridian');
  await page.getByRole('button', { name: 'Поднять Aurora' }).click();
  await page.getByLabel('Поиск моделей для турнира').fill('mimo');
  await expect(page.getByRole('checkbox', { name: 'Aurora' })).toHaveCount(0);
  await expect(page.getByLabel('Effort для Aurora')).toHaveValue('max');
  await page.screenshot({ path: 'test-results/roster-effort.png', fullPage: true });
  await page.getByRole('button', { name: 'Назад к регламенту' }).click();
  await page.getByRole('button', { name: 'К выбору участников' }).click();
  await expect(page.getByLabel('Поиск моделей для турнира')).toHaveValue('mimo');
  await expect(page.getByLabel('Effort для Aurora')).toHaveValue('max');
  await page.getByRole('button', { name: 'Предпросмотр сетки' }).click();
  await expect(page.getByText('Aurora vs Meridian')).toBeVisible();
  await page.getByRole('button', { name: 'Создать турнир' }).click();
  await page.getByRole('link', { name: 'Изменить состав и Effort' }).click();
  await page.getByLabel('Effort для Aurora').selectOption('high');
  await page.getByRole('button', { name: 'Сохранить состав' }).click();
  await page.getByRole('button', { name: 'Запустить турнир' }).click();
  const tournamentUrl = new URL(page.url()).pathname;
  await page.getByRole('link', { name: /Матч 1/ }).click();
  const matchUrl = new URL(page.url()).pathname;
  await page.getByRole('button', { name: 'Начать партию' }).click();
  await expect(page.locator('.player-bar').filter({ hasText: 'Aurora' })).toContainText('Effort High');
  await expect(page.locator('.player-bar').filter({ hasText: 'Meridian' })).toContainText('Effort Авто');
  await page.getByRole('button', { name: 'a1 · ладья' }).focus();
  await page.keyboard.press('ArrowUp');
  await expect(page.getByRole('button', { name: 'a2 · пешка' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('.move-dot')).toHaveCount(2);
  await page.keyboard.press('Escape');
  const copy = page.getByRole('button', { name: 'Скопировать запрос' });
  await copy.click();
  await expect(page.getByText('Скопировано')).toBeVisible();
  const packet = await page.evaluate(() => navigator.clipboard.readText());
  expect(packet).toContain('[YOUR_VISIBLE_STATE]');
  await copy.click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(packet);
  await fillResponse(page, 'ACTION: {"type":"move","from":"e2","to":"e5"}');
  await page.getByRole('button', { name: 'Проверить' }).click();
  await expect(page.getByRole('alert')).toContainText('действие запрещено');
  await expect(page.locator('.square.to')).toHaveCount(0);
  await fillResponse(page, 'ACTION: {"type":"move","from":"e2","to":"e4"}\nSAY: Начинаем.');
  await page.getByRole('button', { name: 'Проверить' }).click();
  await expect(page.getByRole('button', { name: 'e4 · пешка' })).toHaveClass(/to/);
  await expect(page.locator('.say-line')).toHaveCount(0);
  await page.getByRole('button', { name: 'Пауза' }).click();
  await page.reload();
  await page.getByRole('button', { name: 'Продолжить' }).click();
  await expect(page.getByRole('button', { name: 'e4 · пешка' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(1366);
  await page.screenshot({ path: 'test-results/chess-1366.png', animations: 'disabled' });
  const bottom = await page.locator('.player-bar').last().boundingBox();
  expect(bottom!.y + bottom!.height).toBeLessThanOrEqual(768);
  await page.setViewportSize({ width: 1920, height: 1080 });
  await page.screenshot({ path: 'test-results/chess-1920.png', animations: 'disabled' });
  await fillResponse(page, 'ACTION: {"type":"resign"}');
  await page.getByRole('button', { name: 'Проверить' }).click();
  await expect(page.locator('.result-bar')).toContainText('Сдача');
  await page.getByRole('link', { name: 'Открыть повтор', exact: true }).first().click();
  await page.getByLabel('Композиция').selectOption('shorts_9_16');
  await page.getByRole('button', { name: 'Следующий кадр' }).click();
  await expect(page.locator('.replay-quote')).toContainText('Начинаем.');
  await page.getByLabel('С кадра').fill('1');
  await page.getByLabel('По кадр').fill('1');
  const [subtitles] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'SRT' }).click()]);
  const subtitleText = await readFile((await subtitles.path())!, 'utf8');
  expect(subtitleText).toContain('00:00:00,000 --> 00:00:01,600');
  expect(subtitleText).toContain('Начинаем.');
  const [video] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'WebM' }).click()]);
  expect(video.suggestedFilename()).toMatch(/\.webm$/);
  await video.saveAs('test-results/replay-vertical.webm');
  await expect(page.getByRole('heading', { name: 'Сохранённые клипы' })).toBeVisible();
  await expect(page.getByRole('link', { name: /^WEBM ·/ })).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
  const health = await (await page.request.get('/health')).json();
  const { ffmpeg } = health;
  if (ffmpeg) {
    await page.getByLabel('Композиция').selectOption('stream_16_9');
    const [mp4] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'MP4' }).click()]);
    expect(mp4.suggestedFilename()).toMatch(/\.mp4$/);
    await mp4.saveAs('test-results/replay-wide.mp4');
    await expect(page.getByRole('link', { name: /^MP4 ·/ })).toBeVisible();
    await expect(page.getByRole('alert')).toHaveCount(0);
  } else {
    await expect(page.getByRole('button', { name: 'MP4' })).toBeDisabled();
    await expect(page.getByText(/winget install Gyan.FFmpeg/)).toBeVisible();
  }
  const backup = await page.request.post('/api/v1/backup');
  expect(backup.ok()).toBe(true);
  const archive = await backup.body();
  const files = unzipSync(archive);
  expect(Object.keys(files).filter(name => name.startsWith('media/'))).toHaveLength(ffmpeg ? 2 : 1);
  const validated = await page.request.post('/api/v1/restore/validate', { data: archive, headers: { 'Content-Type': 'application/zip' } });
  expect(validated.ok()).toBe(true);
  const replayUrl = new URL(page.url()).pathname;
  await page.goto(tournamentUrl);
  const confirmDeletion = async (dialog: import('@playwright/test').Dialog) => {
    if (dialog.type() === 'prompt') await dialog.accept('УДАЛИТЬ');
    else await dialog.accept();
  };
  page.on('dialog', confirmDeletion);
  try {
    await page.getByRole('button', { name: 'Удалить турнир' }).click();
    await expect(page).toHaveURL(/\/tournaments$/);
  } finally { page.off('dialog', confirmDeletion); }
  for (const deleted of [tournamentUrl, matchUrl, replayUrl]) {
    expect((await page.request.get('/api/v1' + deleted)).status()).toBe(404);
  }
  expect(await (await page.request.get('/api/v1/rankings?game=chess')).json()).toEqual([]);
  for (const file of Object.keys(files).filter(name => name.startsWith('media/'))) {
    await expect(access(join(dirname(health.storage), file))).rejects.toMatchObject({ code: 'ENOENT' });
  }
  expect(external).toEqual([]);
});

test('eight players get seeded bracket slots before launch', async ({ page, request }) => {
  const entrants: string[] = [];
  for (let index = 1; index <= 8; index++) {
    const result = await request.post('/api/v1/participants', { data: { displayName: 'Seed ' + index, provider: 'QA', model: 'Fixture ' + index } });
    expect(result.ok()).toBe(true);
    entrants.push((await result.json()).id);
  }
  const created = await request.post('/api/v1/tournaments', { data: { title: 'Восемь участников', game: 'chess', entrants, seeding: 'manual',
    fairness: { preset: 'STRICT' } } });
  const { id } = await created.json();
  await page.goto('/tournaments/' + id);
  await page.getByRole('button', { name: 'Подготовить сетку' }).click();
  await expect(page.getByText('Сетка готова', { exact: true })).toBeVisible();
  await expect(page.locator('.pair')).toHaveCount(4);
  await expect(page.locator('.pair').first()).toContainText('Seed 1');
  await expect(page.locator('.pair').first()).toContainText('Seed 8');
  await expect(page.locator('.pair').last()).toContainText('Seed 3');
  await expect(page.locator('.pair').last()).toContainText('Seed 6');
  await page.getByRole('button', { name: 'Запустить турнир' }).click();
  await expect(page.getByText('Активен', { exact: true })).toBeVisible();
  await page.getByRole('link', { name: /Матч 1/ }).click();
  await page.getByRole('button', { name: 'Начать партию' }).click();
  await fillResponse(page, 'ACTION: {"type":"move","from":"e2","to":"e4"}');
  const check = page.getByRole('button', { name: 'Проверить' });
  await expect(check).toBeDisabled();
  await expect(page.getByLabel('Источник ответа', { exact: true })).not.toHaveValue('');
  await page.getByRole('checkbox', { name: 'Подтверждаю, что ответ получен из этого чата' }).check();
  await check.click();
  await expect(page.getByRole('button', { name: 'e4 · пешка' })).toHaveClass(/to/);
});

test('four-model Connect Four tournament and clipboard fallback', async ({ page, request }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'clipboard', {
    value: { writeText: async () => { throw new DOMException('Denied', 'NotAllowedError'); } },
  }));
  const players = [];
  for (const name of ['ChatGPT — Model A', 'Claude — Model B', 'Gemini — Model C', 'Grok — Model D']) {
    const response = await request.post('/api/v1/participants', { data: { displayName: name, provider: 'QA', model: name, version: 'Fixture 1' } });
    expect(response.status()).toBe(201);
    players.push((await response.json()).id);
  }
  const created = await request.post('/api/v1/tournaments', { data: { title: 'AI Championship — Connect Four', game: 'connect4',
    entrants: players, bestOf: 3, seed: 'four-model-e2e', fairness: { speechMode: 'DIALOGUE' } } });
  expect(created.status()).toBe(201);
  const { id } = await created.json();
  await page.goto('/tournaments/' + id);
  await page.getByRole('button', { name: 'Запустить турнир' }).click();
  await page.getByRole('link', { name: /Матч 1/ }).first().click();
  await page.getByRole('button', { name: 'Начать партию' }).click();
  const matchId = page.url().split('/').at(-1)!;
  await page.getByRole('button', { name: 'Скопировать запрос' }).click();
  await expect(page.getByText(/Текст выделен/)).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Текст пакета' })).toBeFocused();
  await fillResponse(page, 'ACTION: {"type":"drop","column":4}\nSAY: Центр занят.');
  await page.getByRole('button', { name: 'Проверить' }).click();
  await expect(page.locator('.connect4 .grid-cell.last .disc')).toHaveCount(1);
  await expect(page.locator('.say-line')).toHaveText('Центр занят.');
  await fillResponse(page, 'ACTION: {"type":"drop","column":99}');
  await page.getByRole('button', { name: 'Проверить' }).click();
  await expect(page.getByRole('button', { name: 'Скопировать исправление' })).toBeVisible();
  await expect(page.locator('.connect4 .disc')).toHaveCount(1);

  async function finishGame(id: string, sequence: number[]) {
    for (const column of sequence) {
      const decision = await (await request.get('/api/v1/matches/' + id + '/current-decision')).json();
      const response = await request.post('/api/v1/decisions/' + decision.id + '/submit', { data: {
        clientRequestId: crypto.randomUUID(), expectedRevision: decision.revision, matchId: id,
        rawResponse: 'DECISION_ID: ' + decision.id + '\nACTION: ' + JSON.stringify({ type: 'drop', column }),
      } });
      expect(response.ok()).toBe(true);
    }
  }
  await finishGame(matchId, [5, 4, 5, 4, 5, 4]);
  let completed = false;
  for (let round = 0; round < 4; round++) {
    const tour = await (await request.get('/api/v1/tournaments/' + id)).json();
    if (tour.status === 'COMPLETED') { completed = true; break; }
    for (const match of tour.rounds.flatMap((row: { matches: { id: string; status: string }[] }) => row.matches)) {
      if (match.status !== 'SCHEDULED' && match.status !== 'IN_PROGRESS') continue;
      for (let game = 0; game < 3; game++) {
        const current = await (await request.get('/api/v1/matches/' + match.id)).json();
        if (current.status === 'COMPLETED') break;
        expect((await request.post('/api/v1/matches/' + match.id + '/start')).ok()).toBe(true);
        await finishGame(match.id, [4, 5, 4, 5, 4, 5, 4]);
      }
    }
  }
  expect(completed).toBe(true);
  await page.goto('/tournaments/' + id);
  await expect(page.getByText('Чемпион', { exact: true })).toBeVisible();
  await expect(page.locator('.bracket-lines path')).toHaveCount(2);
  await page.getByRole('link', { name: 'Рейтинги' }).click();
  await page.getByLabel('Игра рейтинга').selectOption('connect4');
  await expect(page.locator('tbody tr')).toHaveCount(4);
});

test('custom catalogue profile can be edited, archived, filtered and deleted', async ({ page }) => {
  await page.goto('/participants');
  await page.getByRole('button', { name: 'Добавить ИИ' }).click();
  await page.getByLabel('Имя участника').fill('Catalog QA');
  await page.getByLabel('Название модели').fill('catalog-qa-v1');
  // The import catalogue is a separate, collapsed native <details>. Its select remains in the DOM.
  const manualForm = page.locator('form').filter({ has: page.getByRole('heading', { name: 'Новый участник' }) });
  await expect(manualForm).toBeVisible();
  await expect(manualForm.getByLabel('Площадка', { exact: true })).toHaveCount(0);
  await expect(page.locator('.chat-catalogue').getByLabel('Площадка', { exact: true })).toBeHidden();
  await page.getByText('Дополнительные параметры', { exact: true }).click();
  await page.getByLabel('Длина чата').fill('Длинный');
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click();
  await page.getByLabel('Поиск участников').fill('Catalog QA');
  const card = page.locator('.person-card').filter({ hasText: 'Catalog QA' });
  await expect(card).toContainText('Длинный');
  await card.getByRole('button', { name: 'Изменить' }).click();
  await page.getByLabel('Версия модели').fill('revision 2');
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click();
  await expect(card).toContainText('revision 2');
  await card.getByRole('button', { name: 'Архивировать' }).click();
  await expect(card).toHaveCount(0);
  await page.getByLabel('Фильтр активности').selectOption('archive');
  await expect(card).toContainText('В архиве');
  page.once('dialog', dialog => dialog.accept());
  await card.getByRole('button', { name: 'Удалить' }).click();
  await expect(card).toHaveCount(0);
});

test('game hall opens a preset and live probability follows accepted moves with a disable toggle', async ({ page, request }) => {
  await page.goto('/dashboard');
  await page.getByRole('link', { name: /Крестики-нолики/ }).click();
  await expect(page.getByLabel('Игра', {exact:true})).toBeEnabled();
  await expect(page.getByLabel('Игра', {exact:true})).toHaveValue('tictactoe');
  const entrants: string[]=[];
  for (const name of ['Eval Alpha','Eval Bravo']) {
    const player=await request.post('/api/v1/participants',{data:{displayName:name,model:name}});
    expect(player.ok()).toBeTruthy();
    entrants.push((await player.json()).id);
  }
  const created=await request.post('/api/v1/tournaments',{data:{title:'Live evaluation',game:'tictactoe',entrants}});
  expect(created.ok()).toBeTruthy();
  const tour=await (await request.post('/api/v1/tournaments/'+(await created.json()).id+'/start')).json();
  const match=tour.rounds[0].matches[0].id;
  expect((await request.post('/api/v1/matches/'+match+'/start')).ok()).toBeTruthy();
  await page.goto('/matches/'+match);
  const rail=page.getByRole('img',{name:/Шансы · верх/});
  await expect(rail).toHaveAttribute('aria-label',/ничья 100%/);
  const toggle=page.getByRole('button',{name:'Оценка позиции'});
  await toggle.click();
  await expect(rail).toHaveCount(0);
  await toggle.click();
  await expect(rail).toHaveAttribute('aria-label',/ничья 100%/);
  for (const [index,cell] of ['A1','B1','A2','B2','A3'].entries()) {
    await fillResponse(page, 'ACTION: '+JSON.stringify({type:'place',cell}));
    await page.getByRole('button',{name:'Проверить'}).click();
    await expect(page.locator('.timeline li')).toHaveCount(index+1);
  }
  await expect(page.locator('.win-stroke')).toBeVisible();
  await expect(rail).toHaveAttribute('aria-label',/ничья 0%/);
  await expect(page.getByText('Итог партии',{exact:true})).toBeVisible();
});


test('game hall creates a two-model custom Gomoku match and plays it to completion', async ({ page, request }) => {
  for (const name of ['Duel QA Alpha', 'Duel QA Bravo', 'Duel QA Charlie']) {
    const player = await request.post('/api/v1/participants', { data: { displayName: name, model: name } });
    expect(player.ok()).toBeTruthy();
  }
  await page.goto('/dashboard');
  await page.getByRole('link', { name: /Гомоку/ }).click();
  await expect(page).toHaveURL(/\/matches\/new\?game=gomoku$/);
  await expect(page.getByLabel('Игра', { exact: true })).toBeEnabled();
  await expect(page.getByLabel('Игра', { exact: true })).toHaveValue('gomoku');
  await page.getByLabel('Название матча (необязательно)').fill('Gomoku browser duel');
  await page.getByLabel('Регламент').selectOption('SHOWCASE');
  await page.getByRole('button', { name: 'К выбору участников' }).click();
  await expect(page.getByRole('heading', { name: 'Выбор участников · 0/2' })).toBeVisible();
  await page.getByLabel('Поиск моделей для турнира').fill('Duel QA');
  await page.getByRole('checkbox', { name: 'Duel QA Alpha' }).check();
  await page.getByRole('checkbox', { name: 'Duel QA Bravo' }).check();
  await expect(page.getByRole('checkbox', { name: 'Duel QA Charlie' })).toBeDisabled();
  await page.getByLabel('Effort для Duel QA Alpha').selectOption('high');
  await page.getByRole('button', { name: 'Начать матч' }).click();
  await expect(page).toHaveURL(/\/matches\/[0-9a-f-]+$/);
  await expect(page.getByRole('img', { name: 'ГОМОКУ / ПЯТЬ В РЯД' })).toBeVisible();
  await expect(page.locator('.player-bar').filter({ hasText: 'Duel QA Alpha' })).toContainText('Effort High');
  for (const [i, index] of [0, 15, 1, 16, 2, 17, 3, 18, 4].entries()) {
    await fillResponse(page, 'ACTION: ' + JSON.stringify({ type: 'place', index }));
    await page.getByRole('button', { name: 'Проверить' }).click();
    await expect(page.locator('.timeline li')).toHaveCount(i + 1);
  }
  await expect(page.getByText('Итог партии', { exact: true })).toBeVisible();
});

for (const game of ['tiles2048','wordle'] as const) {
  test(`${game} renders accepted spectator moves live and at the correct replay revision`, async ({ page, request }) => {
    const entrants: string[] = [];
    for (const name of [`${game} QA A`, `${game} QA B`]) {
      const result = await request.post('/api/v1/participants', {data:{displayName:name,model:name}});
      expect(result.ok()).toBe(true); entrants.push((await result.json()).id);
    }
    const draft = await request.post('/api/v1/tournaments', {data:{title:game+' progress',game,entrants,fairness:{preset:'SHOWCASE'}}});
    expect(draft.ok()).toBe(true);
    const tour = await (await request.post('/api/v1/tournaments/'+(await draft.json()).id+'/start')).json();
    const match = tour.rounds[0].matches[0].id;
    expect((await request.post('/api/v1/matches/'+match+'/start')).ok()).toBe(true);
    await page.goto('/matches/'+match);
    const board = page.getByRole('img',{name:game==='tiles2048'?'2048 / ДЕТЕРМИНИРОВАННЫЕ ПЛИТКИ':'WORDLE / EN'});
    const first = board.locator('[data-seat="0"]');
    const second = board.locator('[data-seat="1"]');
    const changed = game==='tiles2048'?'[data-cell="0"][data-value="4"]':'[data-guess="qqqqq"]';
    await expect(board).toBeVisible();
    await expect(first.locator(changed)).toHaveCount(0);
    const action = game==='tiles2048'?{type:'move',direction:'left'}:{type:'guess',word:'qqqqq'};
    await fillResponse(page,'ACTION: '+JSON.stringify(action));
    await page.getByRole('button',{name:'Проверить'}).click();
    await expect(first.locator(changed)).toHaveCount(1);
    await expect(second.locator(changed)).toHaveCount(0);
    if(game==='tiles2048') await expect(first).toContainText('Очки: 4');
    else await expect(first.locator(changed).locator('[data-mark="0"]')).toHaveCount(5);
    await page.getByRole('link',{name:'Открыть повтор'}).click();
    await expect(board).toBeVisible();
    await expect(first.locator(changed)).toHaveCount(0);
    await page.getByRole('slider').fill('1');
    await expect(first.locator(changed)).toHaveCount(1);
    await expect(second.locator(changed)).toHaveCount(0);
  });
}
