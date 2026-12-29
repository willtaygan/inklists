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
  await page.getByRole('button', { name: 'Show completed' }).click();
  await page.locator('ul[aria-label=Completed] [aria-label="Wood glue"]').waitFor(); check('Space completes', true);
  // What ticking looks like: a filled blue circle and a blue line through the words, and gray otherwise.
  const looks = t => page.evaluate(async t => {
    const tick = document.querySelector(`[role=checkbox][aria-label="${t}"]`), line = tick.closest('li').querySelector('.words span');
    await Promise.all(line.getAnimations().map(a => a.finished));
    const c = getComputedStyle(tick, '::before'), l = getComputedStyle(line);
    return [c.backgroundColor, c.borderTopColor, l.textDecorationLine, l.textDecorationLine === 'none' ? '' : l.textDecorationColor].join('|');
  }, t);
  const plain = 'rgba(0, 0, 0, 0)|rgb(61, 61, 61)|none|', blue = c => `${c}|${c}|line-through|${c}`;
  check('a ticked item is crossed off in blue, the others are not', await looks('Wood glue') === blue('rgb(47, 91, 135)') && await looks('Deck screws') === plain, [await looks('Wood glue'), await looks('Deck screws')]);
  await page.emulateMedia({ colorScheme: 'dark' });
  check('and in the dark', await looks('Wood glue') === blue('rgb(156, 195, 232)'), await looks('Wood glue'));
  await page.emulateMedia({ colorScheme: 'light', forcedColors: 'active' });
  const middle = async t => { const b = await page.getByRole('checkbox', { name: t }).boundingBox(); return (await page.screenshot({ clip: { x: b.x + b.width / 2 - 2, y: b.y + b.height / 2 - 2, width: 4, height: 4 } })).toString('base64'); };
  const [on, off] = [await middle('Wood glue'), await middle('Deck screws')];
  check('high contrast shows which circles are ticked', on !== off, [on, off]);
  await page.emulateMedia({ colorScheme: 'light', forcedColors: 'none' });
  await page.locator('#toast button').focus();
  const [ring, bar] = await page.evaluate(() => [getComputedStyle(document.activeElement).outlineColor, getComputedStyle(document.getElementById('toast')).backgroundColor]);
  check('the focus ring on Undo can be seen', ring !== bar, [ring, bar]);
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
