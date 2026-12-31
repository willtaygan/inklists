// Two windows of one browser, and answers that come after the person has gone on to another page.
import { webkit, devices } from 'playwright';
import { startServer, person, admin, inviteOf, call, check, finish, id, unhurried } from './lib.mjs';

const s = await startServer(), errors = [], asked = [];
const browser = await webkit.launch().then(unhurried).catch(async e => { await s.stop(); throw e; });
const job = async (name, work) => { try { await work(); check(name, true); } catch (e) { check(name, false, String(e.stack).slice(0, 500)); } };
const must = (ok, why) => { if (!ok) throw new Error(why); };
try {
  const ann = await person(s, 'Ann', true), ben = await person(s, 'Ben');
  const send = (token, ops) => call(s, 'sync', { epoch: '', cursor: 0, now: Date.now(), ops: ops.map(o => ({ id: id(), made_at: Date.now(), base: 0, ...o })) }, token);
  const list = async (token, name, item) => { const l = id(); await send(token, [{ type: 'list', target: l, create: true, set: { name } }, { type: 'item', target: id(), create: true, list: l, set: { text: item } }]); return l; };
  const one = await list(ann, 'One', 'Milk'), two = await list(ann, 'Two', 'Eggs');
  const ctx = await browser.newContext({ ...devices['iPhone 15'], baseURL: s.url, serviceWorkers: 'block' });
  const open = async url => { const p = await ctx.newPage(); p.setDefaultTimeout(9000); p.on('pageerror', e => errors.push(String(e))); p.on('dialog', d => { asked.push(d.message()); d.accept(); }); await p.goto(url); return p; };
  /** Hold back the answers to one call until told. */
  const hold = async (p, path) => {
    let free, came; const until = new Promise(r => { free = r; }), done = new Promise(r => { came = r; });
    await p.route(`**/api/v1/${path}`, async r => { const a = await r.fetch(); await until; await r.fulfill({ response: a }); came(); });
    return async () => { free(); await done; await p.waitForTimeout(500); };
  };
  const press = (p, name) => p.getByRole('button', { name, exact: true }).click();

  const invite = await open(`/#invite=${inviteOf(admin(s.db, 'add-person', 'Cat'))}`), main = await open('/');
  await invite.getByRole('heading', { name: 'Hello, Cat' }).waitFor(); await invite.getByLabel(/^New password/).fill('half typed');
  await main.getByLabel('Username', { exact: true }).fill('Ann'); await main.getByLabel('Password', { exact: true }).fill('Ann-password'); await press(main, 'Sign in'); await main.getByRole('button', { name: /^One/ }).waitFor();
  await job('an open invite says so when someone signs in in another window, and keeps what is typed', async () => {
    await invite.getByText('You are signed in as Ann on this device.').waitFor();
    must(await invite.getByLabel(/^New password/).inputValue() === 'half typed', 'the password box was emptied');
  });
  await job('leaving the invite, that window keeps up with changes by itself', async () => {
    await press(invite, 'Stay signed in as Ann'); await invite.getByRole('button', { name: /^One/ }).waitFor();
    await main.close(); // so that nothing comes from there
    await call(s, 'lists/share', { id: await list(ben, 'Ben’s news', 'Tea'), with: 'everyone' }, ben);
    await invite.getByRole('button', { name: /^Ben’s news/ }).waitFor();
  });

  const p = invite;
  await job('a slow Save that was left behind does not drop the question on another page', async () => {
    await p.goto(`/#/sharing/${one}`); await p.getByRole('radio', { name: /^Everyone/ }).check();
    const free = await hold(p, 'lists/share'); await press(p, 'Save'); await p.waitForTimeout(300);
    await press(p, 'Back to list'); await p.getByRole('heading', { name: 'One' }).waitFor(); must(asked.length === 1 && asked[0].startsWith('Leave now? The change may already be saved.'), `asked on leaving: ${asked.join(' | ')}`);
    await p.evaluate(h => { location.hash = h; }, `#/sharing/${two}`); await p.getByRole('radio', { name: /^Everyone/ }).check();
    await free();
    await p.getByRole('heading', { name: 'Shared with' }).waitFor(); await press(p, 'Back to list'); await p.getByRole('heading', { name: 'Two' }).waitFor();
    must(asked.length === 2 && asked[1].startsWith('Leave without saving?'), `asked: ${asked.join(' | ')}`);
  });
  await job('a slow Save that was left behind does not win from a later one', async () => {
    const l = await list(ann, 'Three', 'Jam'); let first = true;
    await p.route('**/api/v1/lists/share', async r => { if (first) { first = false; await new Promise(done => setTimeout(done, 2500)); } await r.continue(); });
    await p.goto(`/#/sharing/${l}`); await p.getByRole('radio', { name: /^Everyone/ }).check(); await press(p, 'Save'); await p.waitForTimeout(200);
    await press(p, 'Back to list'); await p.getByRole('heading', { name: 'Three' }).waitFor();
    await p.evaluate(h => { location.hash = h; }, `#/sharing/${l}`); await p.getByRole('radio', { name: /^Just me/ }).check(); await press(p, 'Save');
    await p.getByRole('heading', { name: 'Three' }).waitFor(); await p.waitForTimeout(3000);
    const now = (await call(s, 'lists/sharing', { id: l }, ann)).shared; must(now === 'me', `the list ended up shared with: ${now}`); await p.unroute('**/api/v1/lists/share');
  });
  await job('a Save that went well is not taken for a refusal when the news after it fails', async () => {
    const l = await list(ann, 'Four', 'Rye'), before = asked.length; let down = false;
    await p.route('**/api/v1/sync', r => down ? r.fulfill({ status: 503, contentType: 'application/json', body: '{"ok":false,"error":"busy","message":"Busy."}' }) : r.continue());
    await p.route('**/api/v1/lists/share', async r => { const a = await r.fetch(); down = true; await r.fulfill({ response: a }); });
    await p.goto(`/#/sharing/${l}`); await p.getByRole('radio', { name: /^Everyone/ }).check(); await press(p, 'Save');
    await p.getByText('Saved.', { exact: true }).waitFor(); await p.getByRole('heading', { name: 'Four' }).waitFor(); must(asked.length === before, `asked: ${asked.at(-1)}`);
    down = false; await p.unroute('**/api/v1/lists/share'); await p.unroute('**/api/v1/sync');
  });
  await job('an invite that opens slowly does not cover the page the person went on to', async () => {
    const free = await hold(p, 'invite/check');
    await p.evaluate(h => { location.hash = h; }, `#invite=${inviteOf(admin(s.db, 'add-person', 'Dan'))}`); await p.getByText('Opening your invite…').waitFor();
    await p.evaluate(() => { location.hash = '#/'; }); await p.getByRole('button', { name: /^One/ }).waitFor();
    await free();
    must(await p.getByRole('button', { name: /^One/ }).isVisible(), 'the lists were covered');
  });
  await job('a try that got no answer: the invite says who is signed out, and leads to signing in', async () => {
    await p.unroute('**/api/v1/invite/check'); await p.route('**/api/v1/invite/accept', r => r.abort());
    await p.evaluate(h => { location.hash = h; }, `#invite=${inviteOf(admin(s.db, 'add-person', 'Eve'))}`); await p.getByText('You are signed in as Ann on this device.').waitFor();
    for (const l of [/^New password/, 'The same password again']) await p.getByLabel(l).fill('Eve-password'); await press(p, 'Save and open my lists');
    await p.getByText('Ann is signed out on this device.').waitFor(); await press(p, 'Sign in as Ann'); await p.getByLabel('Password', { exact: true }).fill('Ann-password'); await p.getByLabel('Username', { exact: true }).fill('Ann'); await press(p, 'Sign in'); await p.getByRole('button', { name: /^One/ }).waitFor();
  });
  await job('a name that cannot be invited stays in the box', async () => {
    await press(p, 'Settings'); const box = p.getByLabel('Username for someone new'); await box.fill('Ben'); await press(p, 'Invite');
    await p.getByText('Someone already has that username.').waitFor(); must(await box.inputValue() === 'Ben', 'the box was emptied');
  });
  await job('a refused name does not push out the next one being typed', async () => {
    const box = p.getByLabel('Username for someone new'), free = await hold(p, 'people/add'); await press(p, 'Invite'); await box.fill('Quentin'); await free();
    await p.getByText('Someone already has that username.').waitFor(); must(await box.inputValue() === 'Quentin', `the box holds “${await box.inputValue()}”`);
  });
  await job('Settings without an answer still say why after asking to sign out', async () => {
    await p.route('**/api/v1/devices', r => r.abort()); await p.reload(); await p.getByRole('button', { name: 'Try again' }).waitFor();
    await p.route('**/api/v1/logout', r => r.abort()); await press(p, 'Sign out of this device');
    await p.getByText('There is no connection. Try again when you have a signal.').nth(1).waitFor();
    must(await p.getByText('There is no connection. Try again when you have a signal.').count() === 2, 'it does not say why once for each');
    await p.unroute('**/api/v1/devices'); await p.unroute('**/api/v1/logout');
  });
  await job('what is pasted or typed is never cut off without a word', async () => {
    const lines = Array.from({ length: 60 }, (_, n) => `Pasted thing ${n + 1}`).join(' '); // as a browser pastes 60 lines into a box of one line
    await p.goto(`/#/list/${one}`); const box = p.getByLabel('Add an item'); await box.click(); await p.keyboard.insertText(lines); await box.press('Enter'); await p.waitForTimeout(300);
    must(await box.inputValue() === lines, 'the end is gone'); must(await box.evaluate(e => e.validationMessage) === `That is ${lines.length - 500} characters too long. The most is 500.`, 'it does not say so');
    await box.fill(lines.slice(0, 500)); await press(p, 'Add'); await p.getByRole('checkbox', { name: lines.slice(0, 500), exact: true }).waitFor();
    await press(p, 'Edit Milk'); const edit = p.getByLabel('Edit item'); await edit.fill(''); await edit.click(); await p.keyboard.insertText(lines); await press(p, 'Save');
    must(await edit.isVisible() && await edit.inputValue() === lines, 'the edit lost its end'); await press(p, 'Cancel');
  });
  await job('an invite that no longer works follows a sign-out in another window, and the sign-in page says who was signed out', async () => {
    const link = inviteOf(admin(s.db, 'add-person', 'Fay')); admin(s.db, 'invite', 'Fay'); const old = await open(`/#invite=${link}`); await old.getByRole('button', { name: 'Open my lists' }).waitFor();
    for (const d of (await call(s, 'devices', {}, ann)).devices.filter(d => d.person === 'Ann' && !d.this_device)) await call(s, 'devices/sign-out', { id: d.id }, ann);
    await p.getByText('Ann was signed out on this device.').waitFor(); await old.getByRole('button', { name: 'Go to sign in' }).waitFor();
  });
  check('no screen reported an error', errors.length === 0, errors);
} catch (e) { check('the walk-through finished', false, String(e.stack).slice(0, 700)); } finally { await browser.close(); await s.stop(); }
finish('windows');
