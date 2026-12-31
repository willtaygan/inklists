// The real screens in Safari's engine at iPhone size: two family members' phones side by side.
import { mkdirSync, renameSync } from 'node:fs';
import { webkit, devices } from 'playwright';
import { startServer, admin, inviteOf, check, finish, root, runPhp, shareNew, unhurried } from './lib.mjs';

const shots = `${root}/test-results`; mkdirSync(shots, { recursive: true });
const s = await startServer();
const browser = await webkit.launch().then(unhurried);
const errors = [], asked = [];
let answer = true; // to the browser's own yes/no boxes
try {
  const phone = async (invite, scheme = 'light') => {
    const ctx = await browser.newContext({ ...devices['iPhone 15'], baseURL: s.url, colorScheme: scheme });
    // Lets a test drop the phone's database connection the way iOS does to an app in the background.
    await ctx.addInitScript(() => { const open = IDBFactory.prototype.open; IDBFactory.prototype.open = function (...a) { const r = open.apply(this, a); r.addEventListener('success', () => { window.phoneDb = r.result; }); return r; }; });
    // Lets a test hold back or fail the phone's syncing: window.net = 'hold' or 'fail'.
    await ctx.addInitScript(() => {
      const real = window.fetch; Object.assign(window, { held: [], sent: 0, syncs: 0 });
      window.fetch = (url, o) => {
        if (!String(url).endsWith('/sync')) return real(url, o);
        window.syncs++;
        const go = async () => { const r = await real(url, o); if (JSON.parse(o.body).ops.length) window.sent++; return r; };
        if (window.net === 'fail') return Promise.reject(new TypeError('no signal'));
        return window.net === 'hold' ? new Promise((yes, no) => window.held.push(() => go().then(yes, no))) : go();
      };
    });
    const page = await ctx.newPage();
    page.setDefaultTimeout(9000);
    page.on('pageerror', e => errors.push(String(e)));
    page.on('dialog', d => { asked.push(d.message()); return answer ? d.accept() : d.dismiss(); });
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
    check('the invite page says which name to sign in with', (await p.locator('main').innerText()).includes(`Your username is ${name}`));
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
  await alex.getByLabel('Username for someone new').fill('Robin');
  await alex.getByRole('button', { name: 'Invite', exact: true }).click();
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
  await shareNew(s, 'Groceries');
  check('the add box keeps the keyboard up', await alex.getByLabel('Add an item').evaluate(e => e === document.activeElement));
  await ok('a list shows how many items are open as just the number', async () => { const row = robin.getByRole('button', { name: /Groceries 3 left/ }); await row.waitFor(); if ((await row.locator('.soft').innerText()) !== '3') throw new Error(await row.innerText()); });
  await ok('the list appears on the other phone by itself', () => robin.getByRole('button', { name: /Groceries 3 left/ }).click());

  const t0 = Date.now(); await item(robin, 'Milk').click();
  await alex.getByRole('button', { name: 'Show completed' }).click(); // both keep it open from here on; completed.mjs tests the section itself
  await ok('a tick reaches the other phone in about 3 seconds', async () => { await ticked(alex, 'Milk'); check('…measured under 4.5 s', Date.now() - t0 < 4500, Date.now() - t0); });
  await alex.screenshot({ path: `${shots}/2-list.png`, fullPage: true });
  await robin.getByRole('button', { name: 'Show completed' }).click();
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

  // Slow connection: news arrives with one reply while the next request hangs. A tap must do what the screen shows.
  await robin.evaluate(() => { window.net = 'hold'; });
  await ok('news is drawn while the next request is still on its way', async () => {
    await robin.waitForFunction(() => window.held.length === 1);
    const before = await alex.evaluate(() => window.sent);
    await item(alex, 'Eggs').click(); await alex.waitForFunction(n => window.sent > n, before);
    await robin.evaluate(() => { dispatchEvent(new Event('online')); window.held[0](); });
    await robin.waitForFunction(() => window.held.length === 2);
    await ticked(robin, 'Eggs');
  });
  await robin.evaluate(() => { window.net = 'ok'; window.held.slice(1).forEach(go => go()); });
  await alex.locator('ul[aria-label=Completed] [aria-label=Eggs]').waitFor(); // it has moved there
  await item(alex, 'Eggs').click(); await ticked(alex, 'Eggs', false); await ticked(robin, 'Eggs', false);

  // Without a signal
  await s.stop();
  await item(alex, 'Eggs').click();
  await alex.getByRole('button', { name: 'Edit Milk' }).click(); await alex.getByLabel('Edit item').fill('Oat milk'); await alex.getByRole('button', { name: 'Save' }).click();
  await item(robin, 'Milk').click();
  await robin.getByLabel('Add an item').fill('\u0085'); await robin.getByLabel('Add an item').press('Enter'); await add(robin, 'Bread');
  check('an item of only invisible characters is not added', await robin.locator('[role=checkbox]').evaluateAll(all => all.every(e => /[^\p{Cc}\s]/u.test(e.ariaLabel))));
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

  await alex.waitForTimeout(400); // the line that said it was offline just went, and the app drops a tap on what has only now moved
  await alex.getByRole('button', { name: 'Clear completed' }).click();
  await ok('Clear completed removes them on both phones', async () => { for (const p of [alex, robin]) for (const t of ['Oat milk', 'Eggs']) await gone(item(p, t)); });
  await alex.getByRole('button', { name: 'Undo' }).click();
  await ok('Undo brings them back ticked, on both', async () => { for (const p of [alex, robin]) for (const t of ['Oat milk', 'Eggs']) await ticked(p, t); });

  await robin.getByRole('button', { name: 'Edit Bread' }).click(); await robin.getByRole('button', { name: 'Remove' }).click();
  await gone(item(robin, 'Bread'));
  await robin.getByRole('button', { name: 'List settings' }).click(); await robin.getByRole('button', { name: 'Restore removed items' }).click();
  await robin.getByRole('button', { name: 'Restore Bread' }).click();
  await ok('a removed item can be restored', async () => { await robin.getByText('Nothing was removed').waitFor(); await item(alex, 'Bread').waitFor(); });

  await alex.getByRole('button', { name: 'List settings' }).click(); await alex.getByRole('button', { name: 'Rename list' }).click();
  await alex.getByLabel('Rename list').fill('Shopping'); await alex.getByLabel('Rename list').press('Enter');
  await ok('a list can be renamed', () => alex.getByRole('heading', { name: 'Shopping' }).waitFor());
  await alex.getByRole('button', { name: 'List settings' }).click(); await alex.getByRole('button', { name: 'Archive list' }).click();
  await ok('and archived', async () => { await gone(alex.getByRole('button', { name: /Shopping/ })); await alex.getByRole('button', { name: 'Archived lists' }).click(); });
  await alex.getByRole('button', { name: /Shopping/ }).click(); await alex.getByText('This list is archived.').waitFor();
  await alex.getByRole('button', { name: 'List settings' }).click(); await alex.getByRole('button', { name: /^Bring back from/ }).click(); await alex.getByText('Brought back from archive').waitFor(); await alex.getByRole('button', { name: 'All lists' }).click();
  await ok('and brought back', () => alex.getByRole('button', { name: /Shopping/ }).waitFor());

  for (const [p, n] of [[alex, 'list screen'], [robin, 'removed screen']]) {
    const small = await p.evaluate(() => [...document.querySelectorAll('button,input')].filter(e => e.offsetParent && e.getBoundingClientRect().height < 44).map(e => e.outerHTML));
    check(`everything you tap is big enough (${n})`, small.length === 0, small);
    check(`nothing runs off the side (${n})`, await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  }

  const cakes = 'a' + '🎂'.repeat(79), box = alex.getByLabel('New list'); // 80 characters, though a browser counts 159
  await box.fill(cakes + '🎂'); await box.press('Enter');
  check('a list name that is too long is refused in words, and kept', await box.evaluate(e => e.validationMessage) === 'That is 1 character too long. The most is 80.' && await box.inputValue() === cakes + '🎂');
  await box.fill(cakes); await box.press('Enter');
  await ok('80 characters fit, whole', () => alex.getByRole('heading', { name: cakes, exact: true }).waitFor());
  await alex.getByRole('button', { name: 'All lists' }).click();

  // An item added without a signal to a list that the restored copy does not have.
  await alex.getByLabel('New list').fill('Party'); await alex.getByLabel('New list').press('Enter');
  await alex.getByRole('heading', { name: 'Party' }).waitFor();
  await shareNew(s, 'Party'); await robin.goto('/#/'); await robin.getByRole('button', { name: /Party/ }).click();
  await robin.getByRole('heading', { name: 'Party' }).waitFor();
  await s.stop();
  await add(robin, 'Balloons');
  runPhp(`InkLists\\Db::open(getenv('DB'))->exec("DELETE FROM list_people; DELETE FROM lists WHERE name = 'Party'; UPDATE counter SET epoch = 'restored'");`, { DB: s.db });
  await s.start();
  const notice = robin.getByRole('region', { name: 'Not saved' });
  await ok('an edit that could not be kept is shown', async () => { await robin.evaluate(() => dispatchEvent(new Event('online'))); await notice.getByText('Balloons (Party)').waitFor(); });
  await robin.screenshot({ path: `${shots}/8-not-saved-dark.png` });
  await robin.reload();
  await ok('and still is after closing the app', () => notice.getByText('Balloons (Party)').waitFor());
  await ok('until it is read', async () => { await notice.getByRole('button', { name: 'OK' }).click(); await notice.waitFor({ state: 'hidden' }); await robin.reload(); await robin.getByRole('button', { name: 'Settings' }).or(robin.getByRole('button', { name: 'All lists' })).first().waitFor(); check('…and does not come back', !await notice.isVisible()); });
  await alex.goto('/#/');
  await robin.goto('/#/'); await robin.getByRole('button', { name: /Shopping/ }).click();
  await robin.evaluate(() => { window.net = 'fail'; });
  await add(robin, 'Unsent tea');

  await alex.getByRole('button', { name: 'Settings' }).click();
  await alex.getByRole('button', { name: 'Sign out Robin’s iPhone' }).waitFor();
  await alex.screenshot({ path: `${shots}/5-settings.png`, fullPage: true });
  await alex.getByRole('button', { name: 'Sign out Robin’s iPhone' }).click();
  await robin.evaluate(() => { window.net = 'ok'; dispatchEvent(new Event('online')); });
  await ok('a phone signed out from afar shows the sign-in page', () => robin.getByRole('button', { name: 'Sign in' }).waitFor());
  const left = await robin.evaluate(() => new Promise(r => { const o = indexedDB.open('inklists'); o.onsuccess = () => { const q = o.result.transaction('items').objectStore('items').count(); q.onsuccess = () => r(q.result); }; }));
  check('and the lists are gone from it', left === 0, left);
  await robin.screenshot({ path: `${shots}/6-signin-dark.png` });
  await robin.getByLabel('Username', { exact: true }).fill('robin'); await robin.getByLabel('Password', { exact: true }).fill('wrong-password');
  await ok('the eye on the sign-in page', () => eyes(robin, 'Password', '6-signin-eye-dark'));
  check('signing in has one password box', await robin.locator('.pass').count() === 1);
  await robin.locator('.pass').getByRole('button').click(); await robin.getByRole('button', { name: 'Sign in' }).click();
  await ok('a wrong password says so', () => robin.getByText('That username and password do not match').waitFor());
  check('and hides the password again', await robin.locator('.pass input[type=password]').count() === 1);
  const wasAsked = async () => { for (let i = 0; !asked.length; i++) { if (i > 80) throw new Error('nothing was asked'); await new Promise(r => setTimeout(r, 100)); } };
  const freshPage = p => p.waitForFunction(() => document.querySelector('[name=name]')?.value === '' && !document.querySelector('[name=name][readonly]'));
  const signInAs = async who => { await robin.getByLabel('Username', { exact: true }).fill(who); await robin.getByLabel('Password', { exact: true }).fill(`${who}-password`); await robin.getByRole('button', { name: 'Sign in' }).click(); };
  answer = false; asked.length = 0; await signInAs('Alex');
  await ok('signing in as someone else asks before dropping unsent edits', async () => { await wasAsked(); await freshPage(robin); await robin.getByText('Sign in as Robin').waitFor(); check('…and says whose and how many', /^1 change .*Robin/.test(asked.join()), asked); });
  answer = true;
  await robin.getByLabel('Username', { exact: true }).fill('Robin');
  await robin.getByLabel('Password', { exact: true }).fill('Robin-password'); await robin.getByRole('button', { name: 'Sign in' }).click();
  await ok('signing back in brings the lists back', () => robin.getByRole('button', { name: /Shopping/ }).waitFor());
  await ok('and saying no kept the unsent edit', async () => { await robin.getByRole('button', { name: /Shopping/ }).click(); await item(robin, 'Unsent tea').waitFor(); await robin.locator('#status').waitFor({ state: 'hidden' }); await robin.goto('/#/'); });
  await robin.getByRole('button', { name: 'Settings' }).click();
  await robin.getByText('This device', { exact: true }).waitFor();
  check('a family member does not see the people page', await robin.getByText('Username for someone new').count() === 0 && await robin.getByLabel('Username for someone new').count() === 0);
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
  await guest.goto('/'); await guest.getByLabel('Username', { exact: true }).fill('ROBIN'); await guest.getByLabel('Password', { exact: true }).fill('Robin-password');
  await ok('the eye on the sign-in page, light', () => eyes(guest, 'Password', '6-signin-eye-light'));
  await guest.getByRole('button', { name: 'Sign in' }).click();
  await ok('a name in capitals signs in', () => guest.getByRole('heading', { name: 'Lists', exact: true }).waitFor());

  // Two windows of one browser: while one asks about unsent edits, the other must not send them as the new person.
  const kim = await phone(inviteOf(admin(s.db, 'add-person', 'Kim'))); await join(kim, 'Kim');
  await kim.getByLabel('New list').fill('Camping'); await kim.getByLabel('New list').press('Enter');
  await kim.getByRole('heading', { name: 'Camping' }).waitFor();
  const second = await kim.context().newPage(); second.setDefaultTimeout(9000);
  await second.goto(kim.url()); await second.getByRole('heading', { name: 'Camping' }).waitFor();
  for (const w of [kim, second]) await w.evaluate(() => { window.net = 'fail'; });
  await add(second, 'Tent');
  await second.getByText('Offline. 1 change').waitFor();
  kim.removeAllListeners('dialog'); asked.length = 0;
  let safe = false;
  kim.on('dialog', async d => {
    asked.push(d.message());
    await second.evaluate(() => { window.net = 'ok'; dispatchEvent(new Event('online')); });
    await new Promise(r => setTimeout(r, 1500));
    await second.reload(); await new Promise(r => setTimeout(r, 1000));
    safe = await second.getByRole('button', { name: 'Sign in' }).isVisible();
    await d.dismiss();
  });
  await kim.goto(`/#invite=${inviteOf(admin(s.db, 'add-person', 'Lee'))}`);
  await kim.getByLabel(/^New password/).fill('Lee-password'); await kim.getByLabel('The same password again').fill('Lee-password'); await kim.getByRole('button', { name: 'Save and open my lists' }).click();
  await ok('saying no on an invite leaves the first person to sign in', async () => { await wasAsked(); await freshPage(kim); await kim.getByText('Sign in as Kim').waitFor(); });
  const owner = () => runPhp(`echo json_encode(InkLists\\Db::all(InkLists\\Db::open(getenv('DB')), "SELECT p.name FROM items i JOIN people p ON p.id = i.created_by WHERE i.text = 'Tent'"));`, { DB: s.db });
  check('another window does not send them as the new person', asked.length === 1 && owner() === '[]', [asked, owner()]);
  check('an app closed while asking and opened again does not go on as the first person', safe);
  await second.close();
  await kim.evaluate(() => { window.net = 'ok'; });
  // Faster than any person: a second tap on Sign in within half a second of the first would count as a double tap.
  const enterAs = async who => { await kim.waitForTimeout(500); await kim.getByLabel('Username', { exact: true }).fill(who); await kim.getByLabel('Password', { exact: true }).fill(`${who}-password`); await kim.getByRole('button', { name: 'Sign in' }).click(); };
  await enterAs('Kim'); await kim.getByRole('button', { name: /Camping/ }).click(); await item(kim, 'Tent').waitFor();
  await ok('they go as the person who made them', async () => { for (let i = 0; owner() !== '[{"name":"Kim"}]'; i++) if (i > 20) throw new Error(owner()); });

  // Edits the server could not keep, not read yet: signing out, or in as someone else, asks too.
  kim.removeAllListeners('dialog'); kim.on('dialog', d => { asked.push(d.message()); return d.dismiss(); });
  await kim.evaluate(() => { window.net = 'fail'; });
  await add(kim, 'Stove');
  runPhp(`InkLists\\Db::open(getenv('DB'))->exec("DELETE FROM items WHERE list_id IN (SELECT id FROM lists WHERE name = 'Camping'); DELETE FROM list_people; DELETE FROM lists WHERE name = 'Camping'; UPDATE counter SET epoch = 'restored 2'");`, { DB: s.db });
  await kim.evaluate(() => { location.hash = '#/settings'; }); await kim.getByRole('button', { name: 'Sign out of this device' }).waitFor();
  asked.length = 0; await kim.evaluate(() => { window.net = 'ok'; });
  await kim.getByRole('button', { name: 'Sign out of this device' }).click();
  const unread = kim.getByRole('region', { name: 'Not saved' }).getByText('Stove (Camping)');
  await ok('signing out asks before dropping an edit refused at that moment', async () => { await unread.waitFor(); check('…and asked once', asked.length === 1, asked); });
  await kim.evaluate(async () => { await fetch('/api/v1/logout', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }); dispatchEvent(new Event('online')); });
  await kim.getByRole('button', { name: 'Sign in' }).waitFor(); asked.length = 0;
  await enterAs('Lee');
  await ok('so does signing in as someone else', async () => { await wasAsked(); await freshPage(kim); await kim.getByText('Sign in as Kim').waitFor(); check('…and asked', asked.length === 1, asked); });
  await enterAs('Kim'); await ok('and the edit is still shown', () => unread.waitFor());

  // An invite that fails leaves the person signed in, and the lists go on being kept in step.
  const inviteFor = who => inviteOf(admin(s.db, 'add-person', who));
  const openInvite = async (invite, who) => { await kim.evaluate(i => { location.hash = `#invite=${i}`; }, invite); await kim.getByRole('heading', { name: `Hello, ${who}` }).waitFor(); await kim.getByLabel(/^New password/).fill(`${who}-password`); await kim.getByLabel('The same password again').fill(`${who}-password`); };
  const save = () => kim.getByRole('button', { name: 'Save and open my lists' }).click();
  await openInvite(inviteFor('Mia'), 'Mia');
  runPhp(`InkLists\\Db::open(getenv('DB'))->exec('DELETE FROM invites');`, { DB: s.db });
  await save(); await kim.locator('form .error').getByText(/\w/).waitFor();
  await kim.evaluate(() => { location.hash = '#/'; window.syncs = 0; });
  await ok('after a failed invite the lists stay, and stay in step', async () => { await kim.getByRole('heading', { name: 'Lists', exact: true }).waitFor(); await kim.waitForFunction(() => window.syncs > 1); });

  // An edit that arrives while the question is open was not part of the answer.
  const other = await kim.context().newPage(); await other.goto('/'); await other.getByRole('heading', { name: 'Lists', exact: true }).waitFor();
  kim.removeAllListeners('dialog'); asked.length = 0;
  kim.on('dialog', async d => {
    asked.push(d.message());
    if (asked.length > 1) return d.dismiss();
    await other.evaluate(async () => { const { IdbStorage } = await import('/core.js'); await new IdbStorage().add([{ id: 'late-edit-1', type: 'list', target: 'late-list-1', create: true, set: { name: 'Late' }, made_at: Date.now(), base: 0 }], ''); });
    await d.accept();
  });
  await openInvite(inviteFor('Noa'), 'Noa'); await save();
  await ok('an edit made while it asks makes it ask again', async () => { await freshPage(kim); check('…with the new number', /^1 /.test(asked[0]) && /^2 /.test(asked[1]), asked); });
  await other.close(); asked.length = 0;
  await enterAs('Kim'); await ok('and it is kept', () => kim.getByRole('button', { name: /Late/ }).waitFor());

  // An old sign-in's refusal that arrives late must not end the new one.
  const newLink = JSON.parse(runPhp(`$p = InkLists\\Db::open(getenv('DB')); echo json_encode((new InkLists\\Auth($p))->invite(InkLists\\Db::row($p, "SELECT id FROM people WHERE name = 'Kim'")['id']));`, { DB: s.db }));
  await openInvite(newLink.token ?? newLink, 'Kim');
  await kim.evaluate(async () => {
    window.net = 'hold'; window.held.length = 0; dispatchEvent(new Event('online'));
    await fetch('/api/v1/logout', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  });
  await kim.waitForFunction(() => window.held.length > 0);
  await save(); await kim.evaluate(() => { window.net = 'ok'; window.held.forEach(go => go()); });
  await ok('a late refusal of the old sign-in does not end the new one', async () => { await kim.getByRole('button', { name: /Late/ }).waitFor(); await new Promise(r => setTimeout(r, 1500)); check('…and it stays', await kim.getByRole('button', { name: /Late/ }).isVisible()); });

  // The phone's own database keeps the promises that sync.mjs checks with the one in memory.
  const kept = await alex.evaluate(async () => {
    const { IdbStorage } = await import('/core.js'), db = new IdbStorage('test');
    const op = n => ({ id: n, base: 5 }), commit = (epoch, sent, refused) => db.commit({ reset: false, lists: [], items: [], sent, refused, meta: { epoch, cursor: 9 } });
    await commit('one', [], []);
    const rows = await db.add([op('a'), op('b'), op('c')], 'one');
    await commit('one', [rows[0].key], [op('a')]); const same = (await db.read()).waiting.map(w => w.op.base);
    await commit('two', [rows[1].key], [op('b')]); const restored = (await db.read()).waiting.map(w => w.op.base);
    const late = (await db.add([op('d')], 'one'))[0].op.base, fine = (await db.add([op('e')], 'two'))[0].op.base;
    await db.forget(['a']); const refused = (await db.read()).refused.map(o => o.id);
    await db.wipe({}, true); const same2 = (await db.read()).refused.length; await db.wipe({}, false);
    return { same, restored, late, fine, refused, same2, end: (await db.read()).refused.length };
  });
  check('the phone database forgets bases after a restore and keeps refused edits until seen',
    JSON.stringify(kept) === JSON.stringify({ same: [5, 5], restored: [0], late: 0, fine: 5, refused: ['b'], same2: 1, end: 0 }), kept);

  // Two tabs of one browser: signing in, or keeping the old sign-in, in one of them wakes the other.
  const tab1 = await phone(inviteOf(admin(s.db, 'add-person', 'Max'))); await join(tab1, 'Max');
  const secret = 'Max secret list', press = (p, name) => p.getByRole('button', { name }).click();
  await tab1.getByLabel('New list').fill(secret); await tab1.getByLabel('New list').press('Enter'); await tab1.getByRole('heading', { name: secret }).waitFor();
  check('the browser’s own history does not name the list', !(await tab1.title()).includes(secret), await tab1.title());
  await tab1.goto('/#/settings'); await press(tab1, 'Sign out of this device'); await tab1.getByLabel('Username', { exact: true }).waitFor();
  const tab2 = await tab1.context().newPage(); tab2.setDefaultTimeout(9000); await tab2.goto('/'); await tab2.getByLabel('Username', { exact: true }).fill('Half typ');
  await tab1.getByLabel('Username', { exact: true }).fill('Max'); await tab1.getByLabel('Password', { exact: true }).fill('wrong password'); await press(tab1, 'Sign in'); await tab1.locator('.error:not(:empty)').waitFor();
  check('a failed sign-in in one tab leaves what is typed in the other', await tab2.getByLabel('Username', { exact: true }).inputValue() === 'Half typ');
  await tab1.getByLabel('Password', { exact: true }).fill('Max-password'); await press(tab1, 'Sign in');
  await ok('signing in on one tab opens the lists on the other', () => tab2.getByRole('button', { name: new RegExp(secret) }).waitFor());
  const used = inviteOf(admin(s.db, 'add-person', 'Nia')), choose2 = async (p, invite) => { await p.goto('/#/'); await p.getByRole('heading', { name: 'Lists' }).waitFor(); await p.goto(`/#invite=${invite}`); await p.getByLabel(/^New password/).fill('Nia-password'); await p.getByLabel('The same password again').fill('Nia-password'); };
  await choose2(tab1, used); admin(s.db, 'invite', 'Nia'); await press(tab1, 'Save and open my lists'); // a newer link replaced this one
  await ok('a used invite says what to do', () => tab1.getByText('If you already chose a password, sign in with it.').waitFor());
  await tab2.waitForTimeout(500);
  await ok('and the other tab still shows the lists', () => tab2.getByRole('button', { name: new RegExp(secret) }).waitFor());
  await tab1.goto('/#/'); await tab1.goto(`/#invite=${used}`);
  await ok('opening a used invite while signed in leads to the lists', async () => { await tab1.getByText('If you already chose a password').waitFor(); await tab1.getByRole('button', { name: 'Open my lists' }).waitFor(); });
  await ok('and signing in for anyone else', async () => { const p = await phone(used); await p.getByRole('button', { name: 'Go to sign in' }).waitFor(); });

  check('no script errors', errors.length === 0, errors);
  check('the server logged no errors', !/inklists:|Fatal|Warning|Deprecated/.test(s.log()), s.log().match(/.*(inklists:|Fatal|Warning|Deprecated).*/g));
  const good = inviteOf(admin(s.db, 'add-person', 'Ola')); renameSync(s.db, `${s.db}.away`);
  await tab1.goto('/#/'); await tab1.goto(`/#invite=${good}`);
  await ok('a good invite while the server is unavailable can be tried again', async () => {
    try { await tab1.getByRole('button', { name: 'Try again' }).waitFor(); } finally { renameSync(`${s.db}.away`, s.db); }
    await press(tab1, 'Try again'); await tab1.getByRole('heading', { name: 'Hello, Ola' }).waitFor();
  });
} catch (e) { check('the walk-through finished', false, String(e).slice(0, 900) + '\n' + String(e.stack).match(/screens\.mjs:\d+/)); console.log(errors); }
finally { await browser.close(); await s.stop(); }
finish('screens');
