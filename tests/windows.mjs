// Two windows of one browser, and answers that come after the person has gone on to another page.
import { webkit, devices } from 'playwright';
import { startServer, person, admin, inviteOf, call, check, finish, id } from './lib.mjs';

const s = await startServer(), errors = [], asked = [];
const browser = await webkit.launch().catch(async e => { await s.stop(); throw e; });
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
  await main.getByLabel('Your name').fill('Ann'); await main.getByLabel('Password', { exact: true }).fill('Ann-password'); await press(main, 'Sign in'); await main.getByRole('button', { name: /^One/ }).waitFor();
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
    await p.getByText('Ann is signed out on this device.').waitFor(); await press(p, 'Sign in as Ann'); await p.getByLabel('Password', { exact: true }).fill('Ann-password'); await p.getByLabel('Your name').fill('Ann'); await press(p, 'Sign in'); await p.getByRole('button', { name: /^One/ }).waitFor();
  });
  await job('a name that cannot be invited stays in the box', async () => {
    await press(p, 'Settings'); const box = p.getByLabel('Name of someone to invite'); await box.fill('Ben'); await press(p, 'Invite');
    await p.getByText('Someone already has that name.').waitFor(); must(await box.inputValue() === 'Ben', 'the box was emptied');
  });
  check('no screen reported an error', errors.length === 0, errors);
} catch (e) { check('the walk-through finished', false, String(e.stack).slice(0, 700)); } finally { await browser.close(); await s.stop(); }
finish('windows');
