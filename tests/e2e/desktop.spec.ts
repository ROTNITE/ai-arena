import { test, expect } from '@playwright/test';
import { createServer } from '../../apps/server/src/api.js';
import { openStore } from '../../apps/server/src/db/store.js';
import { ArenaDesktop } from '../../apps/server/src/transport/desktop.js';
import { done, event, fakeDesktop } from '../fixtures/arena-desktop-mock.js';

test('Desktop catalogue, live board and human verification alert in the browser', async ({ page }) => {
  let verify = () => {};
  const mock = await fakeDesktop((res, send, index) => {
    if (index !== 0) return done(res, send);
    event(res, { type: 'challenge', kind: 'cloudflare' });
    verify = () => {
      event(res, { type: 'challenge_done' });
      done(res, send);
    };
  });
  const { app, arena } = createServer({ store: openStore(':memory:'), desktop: new ArenaDesktop(mock.port) });
  try {
    const address = await app.listen({ port: 0, host: '127.0.0.1' });
    await page.addInitScript(() => {
      const probe = globalThis as typeof globalThis & { playedArenaAlert?: number };
      const original = OscillatorNode.prototype.start;
      OscillatorNode.prototype.start = function (when) {
        probe.playedArenaAlert = (probe.playedArenaAlert ?? 0) + 1;
        return original.call(this, when);
      };
    });
    await page.goto(address + '/participants');
    expect(await page.evaluate(()=>getComputedStyle(document.documentElement).getPropertyValue('--bg').trim())).toBe('#1d1d1d');
    await page.getByRole('button', { name: 'Синхронизировать модели' }).click();
    await expect(page.getByText('В каталоге клиента: 17. Добавлено: 17. Обновлено: 0.')).toBeVisible();
    const tour = arena.startTournament(arena.createTournament({
      title: 'Auto QA', game: 'tictactoe', entrants: arena.participants().slice(0, 2).map(p => p.id),
    }).id);
    await page.goto(address + '/matches/' + tour.rounds[0].matches[0].id);
    await expect(page.getByRole('checkbox',{name:/Оптимизированные пакеты/})).not.toBeChecked();
    await page.getByRole('button', { name: 'Начать автоигру' }).click();
    const modal = page.getByRole('dialog', { name: 'Нужна проверка человека' });
    await expect(modal).toBeVisible();
    await expect(modal.getByText('проверку Cloudflare', { exact: false })).toBeVisible();
    await expect.poll(() => page.evaluate(() =>
      (globalThis as typeof globalThis & { playedArenaAlert?: number }).playedArenaAlert ?? 0)).toBe(3);
    await modal.getByRole('button', { name: 'Показать окно Arena Desktop' }).click();
    await expect.poll(mock.showCount).toBe(1);
    expect(arena.match(tour.rounds[0].matches[0].id).session?.revision).toBe(0);
    verify();
    await expect(modal).not.toBeVisible();
    await expect(page.getByText('Автоигра завершена. Серия завершена.')).toBeVisible();
    await expect(page.getByText('Победитель · ', { exact: false })).toBeVisible();
    await page.getByText('Диагностика скорости', { exact:true }).click();
    await expect(page.getByRole('link',{name:'Скачать подробный журнал JSON'})).toHaveAttribute('href',/diagnostics\?download=1$/);
    await expect(page.getByText('Статистика принятых ходов')).toBeVisible();
    expect(mock.turns.length).toBe(5);
  } finally {
    await page.close();
    await app.close();
    await mock.close();
  }
});
