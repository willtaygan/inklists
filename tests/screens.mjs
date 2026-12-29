// The real screens in Safari's engine at iPhone size: two family members' phones side by side.
import { mkdirSync } from 'node:fs';
import { webkit, devices } from 'playwright';
import { startServer, admin, inviteOf, check, finish, root } from './lib.mjs';

const shots = `${root}/test-results`; mkdirSync(shots, { recursive: true });
const s = await startServer();
const browser = await webkit.launch();
const errors = [];
try {
  const phone = async (invite, scheme = 'light') => {
    const ctx = await browser.newContext({ ...devices['iPhone 15'], baseURL: s.url, colorScheme: scheme });
    // Lets a test drop the phone's database connection the way iOS does to an app in the background.
    await ctx.addInitScript(() => { const open = IDBFactory.prototype.open; IDBFactory.prototype.open = function (...a) { const r = open.apply(this, a); r.addEventListener('success', () => { window.phoneDb = r.result; }); return r; }; });
    const page = await ctx.newPage();
    page.setDefaultTimeout(9000);
    page.on('pageerror', e => errors.push(String(e)));
    page.on('dialog', d => d.accept());
    await page.goto(`/#invite=${invite}`);
    return page;
  };
  const join = async (p, name) => {
    await p.getByRole('heading', { name: `Hello, ${name}` }).waitFor();
    await p.getByLabel(/^New password/).fill(`${name}-password`); await p.getByLabel('The same password again').fill(`${name}-password`);
    await p.getByRole('button', { name: 'Save and open my lists' }).click();
    await p.getByRole('heading', { name: 'Lists', exact: true }).waitFor();
  };
  const item = (p, t) => p.getByRole('checkbox', { name: t, exact: true });
  const add = async (p, t) => { await p.getByLabel('Add an item').fill(t); await p.getByLabel('Add an item').press('Enter'); await item(p, t).waitFor(); };
  const ok = async (name, work) => { try { await work(); check(name, true); } catch (e) { check(name, false, String(e).slice(0, 400)); } };
  const gone = l => l.waitFor({ state: 'detached' });
  const ticked = (p, t, yes = true) => p.locator(`[role=checkbox][aria-label="${t}"][aria-checked=${yes}]`).waitFor();

  const alex = await phone(inviteOf(admin(s.db, 'add-person', 'Alex', '--admin')));
  // Choosing a password: typed twice, and an eye to look at it.
  const eyes = async (p, label, shot) => {
    const box = p.getByLabel(label, { exact: true }), eye = p.locator('.pass', { has: box }).getByRole('button'), name = await box.inputValue();
    const now = async () => `${await box.getAttribute('type')} ${await eye.getAttribute('aria-label')}`;
    const drawn = () => eye.evaluate(e => { const s = e.querySelector('svg').getBoundingClientRect(); return `${s.width >= 20 && s.height >= 20 ? 'eye' : 'nothing'}${getComputedStyle(e.querySelector('.slash')).display === 'none' ? '' : ' crossed out'}`; });
    check(`${label}: an open eye is drawn, clear of the words`, await drawn() === 'eye' && await box.evaluate(e => parseFloat(getComputedStyle(e).paddingRight)) >= 48, await drawn());
    const size = await eye.boundingBox();
    check(`${label}: hidden at first, with a big enough eye`, await now() === 'password Show password' && size.width >= 44 && size.height >= 44, [await now(), size]);
    await eye.click();
    check(`${label}: the eye shows it and sends nothing`, await now() === 'text Hide password' && await drawn() === 'eye crossed out' && await box.inputValue() === name && await p.locator('.error:not(:empty)').count() === 0, await now());
    check(`${label}: the phone leaves what is typed alone`, await box.evaluate(e => [e.getAttribute('autocapitalize'), e.getAttribute('autocorrect'), e.getAttribute('spellcheck')].join()) === 'off,off,false');
    if (shot) await p.screenshot({ path: `${shots}/${shot}.png` });
    await eye.click();
    check(`${label}: and hides it again`, await now() === 'password Show password');
  };
  const choose = async (p, name, shot) => {
    await p.getByRole('heading', { name: `Hello, ${name}` }).waitFor();
    let sent = 0; p.on('request', r => { if (r.url().endsWith('/invite/accept')) sent++; });
    check('the invite page says which name to sign in with', (await p.locator('main').innerText()).includes(`sign in as ${name}`));
    const [first, second] = [p.getByLabel(/^New password/), p.getByLabel('The same password again')];
    check('password managers are told what the boxes are', await first.getAttribute('autocomplete') === 'new-password' && await second.getAttribute('autocomplete') === 'new-password'
      && await p.locator('input[autocomplete=username]').inputValue() === name);
    await first.fill('a-good-password'); await second.fill('a-good-passwrod');
    await eyes(p, 'New password, at least 8 characters'); await eyes(p, 'The same password again');
    await p.locator('.pass').first().getByRole('button').click();
    await p.getByRole('button', { name: 'Save and open my lists' }).click();
    await p.getByText('not the same').waitFor();
    check('two different passwords are not sent, and both are hidden again', sent === 0 && await p.locator('.pass input[type=password]').count() === 2, sent);
    await p.locator('.pass').first().getByRole('button').click();
    await p.screenshot({ path: `${shots}/${shot}.png` });
  };
  await ok('choosing a password', () => choose(alex, 'Alex', '0-choose-light'));
  await join(alex, 'Alex');
  check('the invite is gone from the address', !alex.url().includes('invite'));
  await alex.screenshot({ path: `${shots}/1-empty.png` });
  await ok('the Home Screen tip shows, and goes away', async () => { await alex.getByRole('button', { name: 'Got it' }).click(); await gone(alex.getByText('Put InkLists on your Home Screen')); });

  await alex.getByRole('button', { name: 'Settings' }).click();
  await alex.getByLabel('Name of someone to invite').fill('Robin');
  await alex.getByRole('button', { name: 'Add' }).click();
  const url = await alex.locator('dialog code').textContent();
  check('the invite link points at this site', url.startsWith(`${s.url}/#invite=`));
  await alex.getByRole('button', { name: 'Close' }).click();
  await alex.getByText('Robin (invited)').waitFor();
  const robin = await phone(inviteOf(url), 'dark');
  await ok('choosing a password, dark', () => choose(robin, 'Robin', '0-choose-dark'));
  await join(robin, 'Robin');
  await alex.getByRole('button', { name: 'All lists' }).click();

  await alex.getByLabel('New list').fill('Groceries'); await alex.getByLabel('New list').press('Enter');
  await alex.getByRole('heading', { name: 'Groceries' }).waitFor();
  for (const t of ['Milk', 'Eggs', 'Oat bran']) await add(alex, t);
  check('the add box keeps the keyboard up', await alex.getByLabel('Add an item').evaluate(e => e === document.activeElement));
  await ok('the list appears on the other phone by itself', () => robin.getByRole('button', { name: /Groceries 3 left/ }).click());

  const t0 = Date.now(); await item(robin, 'Milk').click();
  await ok('a tick reaches the other phone in about 3 seconds', async () => { await ticked(alex, 'Milk'); check('…measured under 4.5 s', Date.now() - t0 < 4500, Date.now() - t0); });
  await alex.screenshot({ path: `${shots}/2-list.png`, fullPage: true });
  await ok('Undo unticks', async () => { await robin.getByRole('button', { name: 'Undo' }).click(); await ticked(robin, 'Milk', false); await ticked(alex, 'Milk', false); });

  await add(alex, '<img src=x onerror=alert(1)>');
  check('typed code is shown as plain text', await alex.locator('#screen img').count() === 0);
  await alex.getByRole('button', { name: /^Edit <img/ }).click();
  await alex.screenshot({ path: `${shots}/3-edit.png` });
  await alex.getByLabel('Edit item').fill('Batteries'); await alex.getByRole('button', { name: 'Save' }).click();
  await ok('a rename reaches the other phone', () => item(robin, 'Batteries').waitFor());

  await alex.evaluate(() => window.phoneDb.close());
  await add(alex, 'Candles').catch(() => {});
  await ok('edits still work after the phone dropped its database', () => item(robin, 'Candles').waitFor());

  // Without a signal
  await s.stop();
  await item(alex, 'Eggs').click();
  await alex.getByRole('button', { name: 'Edit Milk' }).click(); await alex.getByLabel('Edit item').fill('Oat milk'); await alex.getByRole('button', { name: 'Save' }).click();
  await item(robin, 'Milk').click(); await add(robin, 'Bread');
  await ok('it says it is offline and what is waiting', () => robin.getByText('Offline. 2 changes will be sent later.').waitFor());
  await robin.screenshot({ path: `${shots}/4-offline-dark.png`, fullPage: true });
  await robin.reload();
  await ok('reopening without a signal still shows the list and the edits', async () => { await ticked(robin, 'Milk'); await item(robin, 'Bread').waitFor(); });
  await s.start();
  for (const [p, who] of [[alex, 'Alex'], [robin, 'Robin']]) await ok(`back online, ${who} has everyone's edits`, async () => {
    await p.evaluate(() => dispatchEvent(new Event('online')));
    await ticked(p, 'Oat milk'); await ticked(p, 'Eggs'); await item(p, 'Bread').waitFor();
    await p.locator('#status').waitFor({ state: 'hidden' });
  });

  await alex.getByRole('button', { name: 'Clear ticked' }).click();
  await ok('Clear ticked removes them on both phones', async () => { for (const p of [alex, robin]) for (const t of ['Oat milk', 'Eggs']) await gone(item(p, t)); });
  await alex.getByRole('button', { name: 'Undo' }).click();
  await ok('Undo brings them back ticked, on both', async () => { for (const p of [alex, robin]) for (const t of ['Oat milk', 'Eggs']) await ticked(p, t); });

  await robin.getByRole('button', { name: 'Edit Bread' }).click(); await robin.getByRole('button', { name: 'Remove' }).click();
  await gone(item(robin, 'Bread'));
  await robin.getByRole('button', { name: 'List options' }).click(); await robin.getByRole('button', { name: 'Removed items' }).click();
  await robin.getByRole('button', { name: 'Restore Bread' }).click();
  await ok('a removed item can be restored', async () => { await robin.getByText('Nothing was removed').waitFor(); await item(alex, 'Bread').waitFor(); });

  await alex.getByRole('button', { name: 'List options' }).click(); await alex.getByRole('button', { name: 'Rename' }).click();
  await alex.getByLabel('Rename list').fill('Shopping'); await alex.getByLabel('Rename list').press('Enter');
  await ok('a list can be renamed', () => alex.getByRole('heading', { name: 'Shopping' }).waitFor());
  await alex.getByRole('button', { name: 'List options' }).click(); await alex.getByRole('button', { name: 'Archive' }).click();
  await ok('and archived', async () => { await gone(alex.getByRole('button', { name: /Shopping/ })); await alex.getByRole('button', { name: 'Archived lists' }).click(); });
  await alex.getByRole('button', { name: /Shopping/ }).click(); await alex.getByText('This list is archived.').waitFor();
  await alex.getByRole('button', { name: 'List options' }).click(); await alex.getByRole('button', { name: 'Bring back' }).click();
  await ok('and brought back', () => alex.getByRole('button', { name: /Shopping/ }).waitFor());

  for (const [p, n] of [[alex, 'list screen'], [robin, 'removed screen']]) {
    const small = await p.evaluate(() => [...document.querySelectorAll('button,input')].filter(e => e.offsetParent && e.getBoundingClientRect().height < 44).map(e => e.outerHTML));
    check(`everything you tap is big enough (${n})`, small.length === 0, small);
    check(`nothing runs off the side (${n})`, await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  }

  await alex.getByLabel('New list').fill('a' + '🎂'.repeat(80)); await alex.getByLabel('New list').press('Enter');
  await ok('a long list name is cut between characters, not inside one', () => alex.getByRole('heading', { name: 'a' + '🎂'.repeat(79), exact: true }).waitFor());
  await alex.getByRole('button', { name: 'All lists' }).click();

  await alex.getByRole('button', { name: 'Settings' }).click();
  await alex.getByRole('button', { name: 'Sign out Robin’s iPhone' }).waitFor();
  await alex.screenshot({ path: `${shots}/5-settings.png`, fullPage: true });
  await alex.getByRole('button', { name: 'Sign out Robin’s iPhone' }).click();
  await ok('a phone signed out from afar shows the sign-in page', () => robin.getByRole('button', { name: 'Sign in' }).waitFor());
  const left = await robin.evaluate(() => new Promise(r => { const o = indexedDB.open('inklists'); o.onsuccess = () => { const q = o.result.transaction('items').objectStore('items').count(); q.onsuccess = () => r(q.result); }; }));
  check('and the lists are gone from it', left === 0, left);
  await robin.screenshot({ path: `${shots}/6-signin-dark.png` });
  await robin.getByLabel('Your name').fill('robin'); await robin.getByLabel('Password', { exact: true }).fill('wrong-password');
  await ok('the eye on the sign-in page', () => eyes(robin, 'Password', '6-signin-eye-dark'));
  check('signing in has one password box', await robin.locator('.pass').count() === 1);
  await robin.locator('.pass').getByRole('button').click(); await robin.getByRole('button', { name: 'Sign in' }).click();
  await ok('a wrong password says so', () => robin.getByText('do not match').waitFor());
  check('and hides the password again', await robin.locator('.pass input[type=password]').count() === 1);
  await robin.getByLabel('Password', { exact: true }).fill('Robin-password'); await robin.getByRole('button', { name: 'Sign in' }).click();
  await ok('signing back in brings the lists back', () => robin.getByRole('button', { name: /Shopping/ }).waitFor());
  await robin.getByRole('button', { name: 'Settings' }).click();
  await robin.getByText('This device', { exact: true }).waitFor();
  check('a family member does not see the people page', await robin.getByText('Name of someone to invite').count() === 0 && await robin.getByLabel('Name of someone to invite').count() === 0);
  await robin.getByRole('button', { name: 'Sign out of this device' }).click();
  await ok('signing out works', () => robin.getByRole('button', { name: 'Sign in' }).waitFor());

  await ok('a password on show is hidden when the app goes out of sight', async () => {
    const p = await (await browser.newContext({ ...devices['iPhone 15'], baseURL: s.url })).newPage(); p.setDefaultTimeout(9000); await p.goto('/');
    for (const how of ['visibilitychange', 'pagehide']) {
      await p.getByLabel('Password', { exact: true }).fill('secret-password'); await p.getByRole('button', { name: 'Show password' }).click();
      await p.evaluate(how => { Object.defineProperty(document, 'hidden', { get: () => how === 'visibilitychange', configurable: true }); (how === 'pagehide' ? window : document).dispatchEvent(new Event(how)); }, how);
      if (await p.locator('.pass input[type=text]').count()) throw new Error(`still on show after ${how}`);
    }
    // An update that arrived meanwhile waits until nothing typed would be lost.
    await p.evaluate(() => navigator.serviceWorker?.ready); await p.reload(); await p.getByLabel('Password', { exact: true }).fill('half-typed');
    await p.evaluate(() => { window.same = true; navigator.serviceWorker?.dispatchEvent(new Event('controllerchange')); Object.defineProperty(document, 'hidden', { get: () => false, configurable: true }); document.dispatchEvent(new Event('visibilitychange')); });
    await p.waitForTimeout(700);
    if (!await p.evaluate(() => window.same) || await p.getByLabel('Password', { exact: true }).inputValue() !== 'half-typed') throw new Error('an update wiped what was typed');
  });
  await ok('a lost answer does not cost the invite, and a long name fits', async () => {
    const name = 'W'.repeat(40), p = await (await browser.newContext({ ...devices['iPhone 15'], baseURL: s.url, serviceWorkers: 'block' })).newPage(); // else the answer cannot be held back here
    p.setDefaultTimeout(9000); await p.goto(`/#invite=${inviteOf(admin(s.db, 'add-person', name))}`);
    await p.getByRole('heading', { name: `Hello, ${name}` }).waitFor();
    const [wide, screenWide] = await p.evaluate(() => [document.documentElement.scrollWidth, innerWidth]);
    if (wide > screenWide) throw new Error(`the page is ${wide} wide on a ${screenWide} screen`);
    await p.route('**/invite/accept', async r => { await r.fetch(); await r.abort(); }, { times: 1 });
    for (const label of [/^New password/, 'The same password again']) await p.getByLabel(label).fill('a-good-password');
    await p.getByRole('button', { name: 'Save and open my lists' }).click(); await p.getByText('There is no connection').waitFor();
    await p.getByRole('button', { name: 'Save and open my lists' }).click(); await p.getByRole('heading', { name: 'Lists', exact: true }).waitFor();
  });
  const guest = await (await browser.newContext({ ...devices['iPhone 15'], baseURL: s.url })).newPage(); guest.setDefaultTimeout(9000);
  await guest.goto('/'); await guest.getByLabel('Your name').fill('ROBIN'); await guest.getByLabel('Password', { exact: true }).fill('Robin-password');
  await ok('the eye on the sign-in page, light', () => eyes(guest, 'Password', '6-signin-eye-light'));
  await guest.getByRole('button', { name: 'Sign in' }).click();
  await ok('a name in capitals signs in', () => guest.getByRole('heading', { name: 'Lists', exact: true }).waitFor());

  check('no script errors', errors.length === 0, errors);
  check('the server logged no errors', !/inklists:|Fatal|Warning|Deprecated/.test(s.log()), s.log().match(/.*(inklists:|Fatal|Warning|Deprecated).*/g));
} catch (e) { check('the walk-through finished', false, String(e).slice(0, 900) + '\n' + String(e.stack).match(/screens\.mjs:\d+/)); console.log(errors); }
finally { await browser.close(); await s.stop(); }
finish('screens');
