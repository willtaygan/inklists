// The same web app in Edge at laptop size, using only the keyboard where people do.
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';
import { startServer, admin, inviteOf, check, finish, root } from './lib.mjs';
const shots = `${root}/test-results`; mkdirSync(shots, { recursive: true });
const s = await startServer(), errors = [];
const browser = await chromium.launch({ channel: 'msedge' });
try {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 800 }, baseURL: s.url })).newPage();
  page.setDefaultTimeout(9000); page.on('pageerror', e => errors.push(String(e)));
  await page.goto(`/#invite=${inviteOf(admin(s.db, 'add-person', 'Alex', '--admin'))}`);
  await page.getByLabel(/^New password/).fill('laptop-password'); await page.getByLabel('The same password again').fill('laptop-password'); await page.keyboard.press('Enter');
  await page.getByLabel('New list').fill('Hardware store'); await page.keyboard.press('Enter');
  await page.getByRole('heading', { name: 'Hardware store' }).waitFor();
  check('the iPhone tip does not show on a laptop', await page.getByText('Home Screen').count() === 0);
  await page.getByLabel('Add an item').click();
  for (const t of ['Deck screws', 'Wood glue', 'Sandpaper, 120 grit']) { await page.keyboard.type(t); await page.keyboard.press('Enter'); await page.getByRole('checkbox', { name: t }).waitFor(); }
  check('several items can be typed in a row', await page.getByRole('checkbox').count() === 3);
  await page.getByRole('button', { name: 'Lists' }).click(); await page.getByRole('heading', { name: 'Lists', exact: true }).waitFor();
  const words = await page.locator('main').innerText();
  check('the Lists page shows no stray words, and no iPhone tip', !/\b(null|undefined|false)\b|Home Screen/.test(words), words);
  await page.getByRole('button', { name: 'Hardware store' }).click();
  await page.getByRole('checkbox', { name: 'Wood glue' }).focus(); await page.keyboard.press('Space');
  await page.locator('ul[aria-label=Ticked] [aria-label="Wood glue"]').waitFor(); check('Space ticks', true);
  await page.getByRole('button', { name: 'Edit Deck screws' }).focus(); await page.keyboard.press('Enter');
  await page.keyboard.press('Escape'); check('Escape closes the edit box', !await page.locator('dialog').evaluate(d => d.open));
  const tab = await page.context().newPage(); await tab.goto(page.url());
  await tab.getByLabel('Add an item').fill('From a second tab'); await tab.keyboard.press('Enter');
  await page.getByRole('checkbox', { name: 'From a second tab' }).waitFor(); check('two tabs stay in step', true);
  await page.screenshot({ path: `${shots}/7-laptop.png` });
  await page.emulateMedia({ colorScheme: 'dark' }); await page.screenshot({ path: `${shots}/7-laptop-dark.png` }); await page.emulateMedia({ colorScheme: 'light' });
  check('nothing runs off the side', await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await s.stop(); await page.reload(); await page.getByRole('checkbox', { name: 'Deck screws' }).waitFor(); check('it opens without a connection', true);
  check('no script errors', errors.length === 0, errors);
} catch (e) { check('the walk-through finished', false, String(e).slice(0, 900)); } finally { await browser.close(); await s.stop(); }
finish('laptop');
