// The everyday jobs, each from start to finish by the words on the screen alone, the way someone new would find them.
import { mkdirSync } from 'node:fs';
import { webkit, chromium, devices } from 'playwright';
import { startServer, admin, inviteOf, check, finish, root, unhurried } from './lib.mjs';

const s = await startServer(), errors = [], asked = [], shots = `${root}/test-results`; mkdirSync(shots, { recursive: true });
const [safari, edge] = await Promise.all([webkit.launch().then(unhurried), chromium.launch({ channel: 'msedge' }).then(unhurried)]).catch(async e => { await s.stop(); throw e; });
let yes = true;
const iphone = { ...devices['iPhone 15'], colorScheme: 'light' };
const open = async (browser, url, options) => {
  const p = await (await browser.newContext({ baseURL: s.url, ...options })).newPage();
  p.setDefaultTimeout(9000); p.on('pageerror', e => errors.push(String(e)));
  p.on('dialog', d => { asked.push(d.message()); return yes ? d.accept() : d.dismiss(); });
  await p.goto(url); return p;
};
const join = async (p, name) => {
  for (const l of [/^New password/, 'The same password again']) await p.getByLabel(l).fill(`${name}-password`);
  await p.getByRole('button', { name: 'Save and open my lists' }).click(); await p.getByRole('heading', { name: 'Lists', exact: true }).waitFor();
};
const press = (p, name, exact = false) => p.getByRole('button', { name, exact }).click();
const says = (p, text) => p.getByText(text).first().waitFor();
const item = (p, t) => p.getByRole('checkbox', { name: t, exact: true });
const add = async (p, ...all) => { for (const t of all) { await p.getByLabel('Add an item').fill(t); await press(p, 'Add', true); await item(p, t).waitFor(); } };
const words = p => p.locator('#dialog').innerText();
const job = async (name, work) => { try { await work(); check(name, true); } catch (e) { check(name, false, String(e.stack).slice(0, 500)); } };
const both = async (p, name) => { for (const c of ['light', 'dark']) { await p.emulateMedia({ colorScheme: c }); await p.screenshot({ path: `${shots}/${name}-${c}.png` }); } await p.emulateMedia({ colorScheme: 'light' }); };
const must = (ok, why) => { if (!ok) throw new Error(why); };
try {
  const ann = await open(safari, `/#invite=${inviteOf(admin(s.db, 'add-person', 'Ann', '--admin'))}`, iphone);
  await join(ann, 'Ann');
  let sam;

  await job('make a list, find out nobody else sees it, and invite someone from there', async () => {
    await ann.getByLabel('New list').fill('Groceries'); await press(ann, 'Add', true);
    await says(ann, 'Only you can see this list'); must(await ann.evaluate(() => document.activeElement.getAttribute('aria-label')) === 'Add an item', 'the cursor is not in the box'); await both(ann, '20-new-list-phone');
    await press(ann, 'Only you can see this list'); await says(ann, 'Nobody else has been invited yet.');
    await press(ann, 'Invite someone');
    await ann.getByLabel('Username for someone new').fill('Sam'); await press(ann, 'Invite', true);
    await says(ann, 'Sam will see lists shared with everyone. To share others, open a list and tap the line under its name.');
    const link = await ann.locator('code').innerText(); await press(ann, 'Close');
    await ann.getByRole('heading', { name: 'Settings' }).waitFor(); await says(ann, 'Sam (invited)'); await press(ann, 'Back to Shared with'); await says(ann, 'Chosen people');
    must(await ann.getByRole('button', { name: 'Invite someone' }).isVisible(), 'no way to invite the next person from here');
    sam = await open(edge, link, { viewport: { width: 1280, height: 800 }, colorScheme: 'light' }); await join(sam, 'Sam');
    await says(sam, 'No lists yet.');
  });
  await job('share it', async () => {
    await ann.getByText('Chosen people').click(); await press(ann, 'Save'); await says(ann, 'Choose at least one person, or Just me.'); await ann.getByText('Sam', { exact: true }).click(); await press(ann, 'Save');
    await says(ann, 'Saved. Shared with: Chosen people'); await says(ann, 'Shared with chosen people');
    await press(sam, /^Groceries/); await sam.getByRole('heading', { name: 'Groceries' }).waitFor();
  });
  await job('shop: open, complete by the words, undo a mistake, show completed, clear', async () => {
    await add(ann, 'Milk', 'Eggs', 'Bread', 'Salt');
    await says(ann, 'Shared with chosen people');
    const milk = await ann.getByText('Milk', { exact: true }).boundingBox(), pen = await ann.getByRole('button', { name: 'Edit Milk' }).boundingBox();
    must(pen.width >= 44 && pen.height >= 44 && pen.x > milk.x + milk.width, `the pencil: ${JSON.stringify(pen)}`);
    await both(ann, '21-list-phone');
    await ann.getByText('Milk', { exact: true }).tap(); await says(ann, 'Completed (1)');
    await ann.waitForTimeout(500); // the rows just moved up: a tap in that instant is ignored on purpose
    await ann.getByText('Eggs', { exact: true }).tap(); await says(ann, 'Completed (2)'); await press(ann, 'Undo'); await says(ann, 'Completed (1)');
    await press(ann, 'Show completed'); await item(ann, 'Milk').waitFor(); await press(ann, 'Clear completed');
    await says(ann, 'Cleared 1 item. For 30 days, List settings can restore it.'); must(await ann.getByRole('button', { name: 'Undo' }).isVisible(), 'no Undo');
    const [toast, row] = [await ann.locator('#toast').boundingBox(), await ann.getByRole('button', { name: 'List settings' }).boundingBox()];
    must(row.y + row.height <= toast.y, 'the message covers List settings');
    await press(ann, 'All lists'); await press(ann, /^Groceries 3 left/);
  });
  await job('correct a word with the pencil', async () => {
    await press(ann, 'Edit Bread'); await ann.getByLabel('Edit item').fill('Rye bread'); await press(ann, 'Save'); await item(ann, 'Rye bread').waitFor();
  });
  await job('every choice in List settings says what it does, and Close goes back', async () => {
    await press(ann, 'List settings'); await both(ann, '22-list-settings-phone');
    const t = await words(ann);
    for (const w of ['Rename list', 'Shared with', 'Chosen people', 'Restore removed items', 'Items removed in the last 30 days.', 'Archive list', 'Puts this list away for everyone who sees it. Nothing is deleted.']) must(t.includes(w), `${w} is missing: ${t}`);
    await press(ann, 'Close'); await ann.getByRole('heading', { name: 'Groceries' }).waitFor();
    await sam.getByRole('button', { name: 'List settings' }).focus(); await sam.keyboard.press('Enter'); await both(sam, '22-list-settings-laptop'); await sam.keyboard.press('Escape');
    must(await sam.evaluate(() => document.activeElement.textContent) === 'List settings', 'the keyboard lost its place');
    await both(sam, '21-list-laptop');
  });
  await job('fix a mistake later: restore an item, archive a list and bring it back', async () => {
    await press(ann, 'List settings'); await press(ann, 'Restore removed items'); await says(ann, 'Milk'); await press(ann, 'Restore Milk'); await says(ann, 'Restored');
    await press(ann, 'Back to list'); await says(ann, 'Completed (1)');
    await press(ann, 'List settings'); await press(ann, 'Archive list'); await says(ann, 'Archived Groceries'); await press(ann, 'Undo'); await press(ann, /^Groceries/);
    // Leaving for the lists while it is still being archived must not lose the message and its Undo.
    await press(ann, 'List settings'); await ann.evaluate(() => { [...document.querySelectorAll('dialog button')].find(b => b.textContent.startsWith('Archive list')).click(); location.hash = '#/'; });
    await says(ann, 'Archived Groceries'); await press(ann, 'Undo'); await press(ann, /^Groceries/);
    await press(ann, 'List settings'); await press(ann, 'Archive list'); await says(sam, 'This list is archived.'); await press(sam, 'Archived lists'); await press(sam, 'All lists');
    await says(sam, 'No lists here. Look in Archived lists below, or name a new one.'); await both(sam, '26-all-archived-laptop');
    await press(ann, 'Archived lists'); await press(ann, /^Groceries/); await says(ann, 'This list is archived.'); await both(ann, '26-archived-list-phone');
    await press(ann, 'Bring back', true); await says(ann, 'Brought back from archive'); await press(ann, 'Undo'); await says(ann, 'This list is archived.');
    await press(ann, 'List settings'); must((await words(ann)).includes('for everyone who sees it'), await words(ann)); await press(ann, 'Close');
    await press(ann, 'List settings'); await press(ann, 'Bring back from archive'); await says(ann, 'Brought back from archive');
    must(!await ann.getByText('This list is archived.').isVisible(), 'it still says archived');
    await press(ann, 'All lists'); await press(ann, /^Groceries/);
  });
  await job('Back closes what is open first, and asks before it drops a choice', async () => {
    const heading = n => ann.getByRole('heading', { name: n, exact: true }).waitFor(), closed = () => ann.waitForFunction(() => !document.querySelector('dialog').open);
    await press(ann, 'Edit Salt'); await ann.getByLabel('Edit item').fill('Sea salt'); await ann.mouse.click(5, 5); await ann.waitForTimeout(200);
    must(await ann.getByLabel('Edit item').inputValue() === 'Sea salt', 'a tap outside dropped the typing');
    await ann.goBack(); await closed(); await heading('Groceries'); await item(ann, 'Salt').waitFor();
    await press(ann, 'Edit Salt'); await ann.mouse.click(5, 5); await closed(); // nothing typed: a tap outside closes it
    await ann.goBack(); await heading('Lists'); // and leaves nothing behind that Back has to pass
    await press(ann, /^Groceries/); await press(ann, 'List settings'); await press(ann, /^Shared with Chosen/); await says(ann, 'Everyone');
    await ann.goBack(); await heading('Groceries'); await press(ann, 'Shared with chosen people'); await says(ann, 'Everyone');
    asked.length = 0; yes = false; await ann.getByRole('radio', { name: /^Everyone/ }).click(); await press(ann, 'Back to list'); await heading('Shared with');
    await ann.goBack(); await ann.waitForTimeout(300); await heading('Shared with'); must(asked.length === 2, `asked ${asked.length} times`);
    must(await ann.getByRole('radio', { name: /^Everyone/ }).isChecked(), 'the choice was lost');
    yes = true; await ann.goBack(); await heading('Groceries'); must(asked.length === 3, `asked ${asked.length} times`); await says(ann, 'Shared with chosen people');
    await press(ann, 'Shared with chosen people'); await says(ann, 'Everyone'); await press(ann, 'Back to list'); await heading('Groceries'); must(asked.length === 3, 'it asked with nothing changed');
  });
  await job('Settings opened without a connection can be tried again', async () => {
    await press(ann, 'All lists'); await ann.context().setOffline(true); await press(ann, 'Settings'); await ann.getByRole('button', { name: 'Try again' }).waitFor();
    must(!await ann.getByText('Loading…').isVisible(), 'still loading'); await ann.context().setOffline(false); await press(ann, 'Try again'); await says(ann, 'Signed-in devices'); await press(ann, 'All lists'); await press(ann, /^Groceries/);
  });
  await job('an invite for someone else says who is signed in here', async () => {
    const link = `/#invite=${inviteOf(admin(s.db, 'add-person', 'Priya'))}`, own = `/#invite=${inviteOf(admin(s.db, 'invite', 'Sam'))}`, warning = 'You are signed in as Sam on this device.';
    const visit = async l => { await sam.goto('/#/'); await sam.getByRole('heading', { name: 'Lists', exact: true }).waitFor(); await sam.goto(l); await sam.getByRole('heading', { name: /^Hello/ }).waitFor(); };
    await visit(link); await says(sam, warning); await both(sam, '27-other-invite-laptop'); await press(sam, 'Stay signed in as Sam'); await sam.getByRole('heading', { name: 'Lists', exact: true }).waitFor();
    await visit(own); must(!await sam.getByText(warning).isVisible(), 'it warns about their own link');
    admin(s.db, 'invite', 'Sam'); await sam.goto('/#/'); await sam.goto(own); await press(sam, 'Open my lists'); await sam.getByRole('heading', { name: 'Lists', exact: true }).waitFor(); await press(sam, /^Groceries/);
  });
  await job('tell an empty list from a finished one', async () => {
    await press(ann, 'All lists'); await ann.getByLabel('New list').fill('Chores'); await press(ann, 'Add', true); await press(ann, 'All lists'); await says(ann, 'Empty');
    await press(ann, /^Chores/); await add(ann, 'Sweep'); await item(ann, 'Sweep').tap(); await press(ann, 'Hide completed'); await says(ann, 'Everything here is completed.');
    await press(ann, 'All lists'); await says(ann, 'All done'); await both(ann, '23-lists-phone');
  });
  await job('a lost phone: sign it out, after a question', async () => {
    await press(ann, 'Settings'); const out = ann.getByRole('button', { name: /^Sign out Sam’s / }); await out.waitFor(); await both(ann, '24-settings-phone');
    const at = async n => (await ann.getByText(n, { exact: true }).boundingBox()).y;
    must(await at('People') < await at('Signed-in devices') && await at('Signed-in devices') < await at('Sign out of this device'), 'the order');
    asked.length = 0; yes = false; await out.click(); must(asked.length === 1 && /^Sign out Sam’s .+\? .*username and password/.test(asked[0]), `asked: ${asked}`);
    await out.waitFor(); yes = true; await out.click(); await out.waitFor({ state: 'detached' }); await sam.getByRole('button', { name: 'Sign in' }).waitFor();
  });
  await job('a forgotten password: a new link that works', async () => {
    await press(ann, 'Manage Sam'); const t = await words(ann); await both(ann, '25-manage-phone');
    for (const w of ['New password link', 'Remove from InkLists', 'Signs them out everywhere']) must(t.includes(w), `${w} is missing: ${t}`);
    must(await ann.locator('#dialog').evaluate(e => e.scrollWidth <= e.clientWidth), 'a line runs out of the menu');
    await press(ann, 'New password link'); await ann.getByRole('heading', { name: 'New password link for Sam' }).waitFor();
    must(!(await words(ann)).includes('will see lists'), 'it explains sharing to someone who has joined');
    await sam.goto('/'); await sam.goto(await ann.locator('code').innerText()); await join(sam, 'Sam'); await says(sam, 'Groceries'); await press(ann, 'Close');
  });
  await job('nothing runs off the side when zoomed in', async () => {
    const wide = [];
    const id = (await sam.getByRole('button', { name: /^Groceries/ }).click(), await sam.getByRole('heading', { name: 'Groceries' }).waitFor(), sam.url().split('/').at(-1));
    for (const [w, h] of [[640, 400], [320, 200]]) { // 1280 x 800 at 200% and at 400%
      await sam.setViewportSize({ width: w, height: h });
      for (const page of ['#/', `#/list/${id}`, `#/sharing/${id}`, `#/removed/${id}`, '#/settings']) {
        await sam.goto(`/${page}`); await sam.waitForLoadState('networkidle').catch(() => {});
        if (await sam.evaluate(() => document.documentElement.scrollWidth > innerWidth)) wide.push(`${page} at ${w}`);
      }
      await sam.goto(`/#/list/${id}`); await press(sam, 'List settings');
      const d = await sam.locator('#dialog').evaluate(e => [e.scrollWidth <= e.clientWidth, getComputedStyle(e).overflowY]); must(d[0] && d[1] === 'auto', `the menu: ${d}`); await press(sam, 'Close');
    }
    must(!wide.length, wide.join());
  });
  check('a focused text box keeps its straight line', await ann.evaluate(() => { const i = document.querySelector('input'); i.focus(); return getComputedStyle(i).borderRadius; }) === '0px');
  check('no screen reported an error', errors.length === 0, errors);
  check('the server logged no errors', !/inklists:|Fatal|Warning|Deprecated/.test(s.log()));
} catch (e) { check('the walk-through finished', false, String(e.stack).slice(0, 600)); } finally { await Promise.all([safari.close(), edge.close()]); await s.stop(); }
finish('jobs');
