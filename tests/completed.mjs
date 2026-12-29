// The Completed section, at iPhone size in Safari's engine and at laptop size in Edge.
import { mkdirSync } from 'node:fs';
import { webkit, chromium, devices } from 'playwright';
import { startServer, admin, inviteOf, check, finish, root, shareNew, unhurried } from './lib.mjs';

const shots = `${root}/test-results`; mkdirSync(shots, { recursive: true });
const s = await startServer(), errors = [];
const [safari, edge] = await Promise.all([webkit.launch().then(unhurried), chromium.launch({ channel: 'msedge' }).then(unhurried)]);
const wait = ms => new Promise(r => setTimeout(r, ms));
try {
  const open = async (browser, name, options, ...flags) => {
    const p = await (await browser.newContext({ baseURL: s.url, ...options })).newPage();
    p.setDefaultTimeout(9000); p.on('pageerror', e => errors.push(String(e)));
    await p.goto(`/#invite=${inviteOf(admin(s.db, 'add-person', name, ...flags))}`);
    for (const label of [/^New password/, 'The same password again']) await p.getByLabel(label).fill('a-good-password');
    await p.getByRole('button', { name: 'Save and open my lists' }).click();
    await p.getByRole('heading', { name: 'Lists', exact: true }).waitFor();
    return p;
  };
  const ok = async (name, work) => { try { await work(); check(name, true); } catch (e) { check(name, false, String(e).slice(0, 400)); } };
  const item = (p, t) => p.getByRole('checkbox', { name: t, exact: true });
  const add = async (p, ...texts) => { for (const t of texts) { await p.getByLabel('Add an item').fill(t); await p.getByLabel('Add an item').press('Enter'); await item(p, t).waitFor(); } };
  const row = (p, n) => p.getByRole('heading', { name: `Completed (${n})`, exact: true });
  const flip = p => p.getByRole('button', { name: /^(Show|Hide) completed$/ });
  const hidden = async l => { if (await l.count() && await l.isVisible()) throw new Error('it is on screen'); };
  const shot = (p, name) => p.screenshot({ path: `${shots}/${name}.png` });

  const phone = await open(safari, 'Alex', { ...devices['iPhone 15'], colorScheme: 'light' }, '--admin');
  await phone.getByLabel('New list').fill('Groceries'); await phone.getByLabel('New list').press('Enter');
  await add(phone, 'Milk', 'Eggs', 'Bread', 'Coffee');
  const list = phone.url();
  check('there is no Completed row while nothing is completed', await phone.getByText(/^Completed/).count() === 0 || !await phone.getByText(/^Completed/).first().isVisible());

  await item(phone, 'Milk').tap();
  await ok('a tapped item stays a moment, with its line', () => phone.locator('ul[aria-label="To get"] li.done').waitFor());
  await ok('then it moves to Completed, which is hidden at first, and is counted', async () => { await row(phone, 1).waitFor(); await hidden(item(phone, 'Milk')); });
  check('the button says Show, and says it is closed', await flip(phone).innerText() === 'Show' && await flip(phone).getAttribute('aria-expanded') === 'false');
  await ok('the message says Completed, and Undo brings the item back', async () => {
    if (!/^Completed/.test(await phone.locator('#toast').innerText())) throw new Error(await phone.locator('#toast').innerText());
    await phone.getByRole('button', { name: 'Undo' }).click(); await item(phone, 'Milk').waitFor(); await hidden(phone.getByText(/^Completed \(/));
  });

  // Two quick taps in one place: the second must not hit what moved up under the finger.
  await wait(400); // the list must have been still for a moment, or the first tap is ignored too
  const under = await phone.evaluate(() => new Promise(done => {
    const ul = document.querySelector('ul[aria-label="To get"]'), b = ul.firstChild.firstChild.getBoundingClientRect(), x = b.x + b.width / 2, y = b.y + b.height / 2;
    const tap = () => { const e = document.elementFromPoint(x, y); e.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1, clientX: x, clientY: y })); return e.getAttribute('aria-label'); };
    new MutationObserver((_, o) => { if (ul.children.length === 3) { o.disconnect(); done(tap()); } }).observe(ul, { childList: true });
    tap(); setTimeout(done, 5000, 'nothing moved');
  }));
  await wait(1000);
  check('a second tap does not complete the item that moved up', under === 'Eggs' && await item(phone, 'Eggs').getAttribute('aria-checked') === 'false' && await row(phone, 1).isVisible(), under);
  await wait(400); const [eggs, bread] = [await item(phone, 'Eggs').boundingBox(), await item(phone, 'Bread').boundingBox()];
  for (const b of [eggs, bread]) { await phone.touchscreen.tap(b.x + 90, b.y + b.height / 2); await wait(1000); } // at a person's speed, without the pause of unhurried()
  check('while someone taps down the list, nothing moves', await phone.locator('ul[aria-label="To get"] li').count() === 3);
  await ok('and then they all move together', () => row(phone, 3).waitFor());
  await shot(phone, '9-completed-hidden-phone-light');

  await flip(phone).tap();
  await ok('Show opens it', async () => { for (const t of ['Milk', 'Eggs', 'Bread']) await item(phone, t).waitFor(); });
  check('and the button says Hide, and says it is open', await flip(phone).innerText() === 'Hide' && await flip(phone).getAttribute('aria-expanded') === 'true');
  const clear = phone.getByRole('button', { name: 'Clear completed' });
  check('Clear completed comes after the last item', (await clear.boundingBox()).y > (await item(phone, 'Bread').boundingBox()).y);
  await shot(phone, '9-completed-shown-phone-light');
  await phone.reload(); await ok('it is still open after reopening the app', () => item(phone, 'Milk').waitFor());

  // Another person: closed for them, whatever Alex chose.
  await shareNew(s, 'Groceries');
  const dark = await open(safari, 'Robin', { ...devices['iPhone 15'], colorScheme: 'dark' });
  await dark.goto(list); await ok('the choice belongs to one device', async () => { await row(dark, 3).waitFor(); await hidden(item(dark, 'Milk')); });
  await shot(dark, '9-completed-hidden-phone-dark');
  await dark.evaluate(() => { window.flashes = 0; document.addEventListener('animationstart', e => { if (e.animationName === 'news' && /Completed/.test(e.target.innerText)) window.flashes++; }); });
  await item(phone, 'Coffee').tap();
  await ok('when someone else completes an item, the closed row shows it', async () => { await row(dark, 4).waitFor(); if (!await dark.evaluate(() => window.flashes)) throw new Error('no flash'); });
  await ok('it says so when everything is completed', () => dark.getByText('Everything here is completed.').waitFor());
  await shot(dark, '9-completed-all-phone-dark');
  await flip(dark).tap(); await item(dark, 'Coffee').waitFor(); await hidden(dark.getByText('Everything here is completed.'));
  check('but not when the completed items are on screen', true);
  await shot(dark, '9-completed-shown-phone-dark');

  await clear.waitFor(); await clear.tap();
  await ok('Clear completed clears them, the row goes, and Undo brings them back', async () => {
    await phone.getByText('Cleared 4 items').waitFor(); await hidden(phone.getByText(/^Completed \(/)); await hidden(phone.getByText('Everything here is completed.'));
    await phone.getByRole('button', { name: 'Undo' }).click(); await row(phone, 4).waitFor();
  });
  await phone.goto('/#/'); await phone.getByLabel('New list').fill('Hardware'); await phone.getByLabel('New list').press('Enter');
  await add(phone, 'Nails', 'Glue'); await item(phone, 'Nails').tap();
  await ok('another list on this device is open too', async () => { await row(phone, 1).waitFor(); await item(phone, 'Nails').waitFor(); });

  // Keyboard, at laptop size.
  const laptop = await open(edge, 'Kim', { viewport: { width: 1280, height: 800 }, colorScheme: 'light' });
  await laptop.goto(list); await row(laptop, 4).waitFor(); await add(laptop, 'Tea', 'Rice', 'Salt');
  await item(laptop, 'Tea').focus(); await laptop.keyboard.press('Space'); await wait(1000); // a person's speed
  const focused = () => laptop.evaluate(() => document.activeElement.getAttribute('aria-label') ?? document.activeElement.tagName);
  check('after Space the next item has the focus', await focused() === 'Rice', await focused());
  await laptop.keyboard.press('Space'); await row(laptop, 6).waitFor();
  check('and Space works on it at once', await focused() === 'Salt', await focused());
  for (const [scheme, was] of [['light', 'hidden'], ['dark', 'hidden']]) { await laptop.emulateMedia({ colorScheme: scheme }); await shot(laptop, `9-completed-${was}-laptop-${scheme}`); }
  await flip(laptop).focus(); await laptop.keyboard.press('Enter');
  await ok('Show works by keyboard and keeps the focus', async () => { await item(laptop, 'Tea').waitFor(); if (await focused() !== 'Hide completed') throw new Error(await focused()); });
  for (const scheme of ['dark', 'light']) { await laptop.emulateMedia({ colorScheme: scheme }); await shot(laptop, `9-completed-shown-laptop-${scheme}`); }
  await laptop.keyboard.press('Space'); await ok('Hide too', () => item(laptop, 'Tea').waitFor({ state: 'hidden' }));

  const words = p => p.evaluate(() => [document.body.innerText, ...[...document.querySelectorAll('[aria-label]')].map(e => e.getAttribute('aria-label'))].join(' '));
  check('nobody is told "ticked" any more', !/tick/i.test(await words(phone) + await words(laptop)));
  check('no script errors', errors.length === 0, errors);
} catch (e) { check('the walk-through finished', false, String(e).slice(0, 900)); } finally { await Promise.all([safari.close(), edge.close()]); await s.stop(); }
finish('completed');
