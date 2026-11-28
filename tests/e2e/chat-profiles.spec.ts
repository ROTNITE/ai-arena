import {expect,test} from '@playwright/test';

test('web and API profiles import separately and show their effort',async({page})=>{
  await page.goto('/participants');
  await page.getByText('ChatGPT, Z.ai и DeepSeek',{exact:true}).click();
  const panel=page.locator('.chat-catalogue');
  await expect(panel).toHaveAttribute('open','');
  await expect(panel.getByLabel('Площадка',{exact:true})).toBeVisible();
  await panel.getByLabel('Площадка',{exact:true}).selectOption('deepseek');
  await expect(panel.getByText('Thinking',{exact:true})).toBeVisible();
  await expect(panel.getByText('Instant',{exact:true})).toBeVisible();
  await panel.getByRole('button',{name:'Импортировать выбранные'}).click();
  await expect(panel.getByText('Выбрано 2 · добавлено 2 · уже было 0.')).toBeVisible();
  await panel.getByLabel('Подключение',{exact:true}).selectOption('api');
  await expect(panel.getByText('Для автоигры понадобится отдельный ключ API.',{exact:false})).toBeVisible();
  await panel.getByRole('button',{name:'Импортировать выбранные'}).click();
  await expect(page.locator('.person-card').filter({hasText:'DeepSeek API'})).toHaveCount(2);
  await expect(page.locator('.person-card').filter({hasText:'DeepSeek Chat'})).toHaveCount(2);
  const batch=panel.getByRole('button',{name:/Импортировать все API-профили OpenAI и Z.ai/});
  await batch.click();
  await expect(panel.getByText('Выбрано 14 · добавлено 14 · уже было 0.')).toBeVisible();
  await expect(page.locator('.person-card').filter({hasText:'OpenAI API'})).toHaveCount(6);
  await expect(page.locator('.person-card').filter({hasText:'Z.ai API'})).toHaveCount(8);
});
