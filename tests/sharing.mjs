// Who sees a list: with the phone code the app really uses against the real server code, then on the real screens.
import { mkdirSync } from 'node:fs';
import { webkit, chromium, devices } from 'playwright';
import { startServer, person, call, check, finish, id, root, runPhp, admin, inviteOf, unhurried } from './lib.mjs';
import { Store, MemoryStorage } from '../public/static/core.js';

const s = await startServer(), errors = [], shots = `${root}/test-results`; mkdirSync(shots, { recursive: true });
const [safari, edge] = await Promise.all([webkit.launch().then(unhurried), chromium.launch({ channel: 'msedge' }).then(unhurried)]);
try {
  const names = ['Ann', 'Ben', 'Cat'], tokens = {}, who = {};
  for (const n of names) { tokens[n] = await person(s, n, n === 'Ann'); who[n] = (await call(s, 'sync', {}, tokens[n])).me.id; }
  const phone = n => new Store(new MemoryStorage(), async body => { const r = await call(s, 'sync', body, tokens[n]); if (!r.ok) throw new Error(r.error); return r; });
  const share = (n, list, to) => call(s, 'lists/share', { id: list, with: to }, tokens[n]);
  const has = async (p, list) => { await p.sync(); const v = p.view(); return v.lists.has(list) || [...v.items.values()].some(i => i.list === list); };
  const op = (type, target, set, more = {}) => ({ id: id(), type, target, set, made_at: Date.now(), base: 0, ...more });
  const send = (n, ops) => call(s, 'sync', { cursor: 0, epoch: '', now: Date.now(), ops }, tokens[n]);

  const [ann, ben, cat] = names.map(phone), L = id(), milk = id(), eggs = id(), old = id();
  await ben.sync(); await cat.sync(); // phones that already know this server
  await ann.edit([{ type: 'list', target: L, create: true, set: { name: 'Presents' } }, ...[[milk, 'Milk'], [eggs, 'Eggs'], [old, 'Old']].map(([i, text]) => ({ type: 'item', target: i, create: true, list: L, set: { text } }))]);
  check('a new list shows as Just me before it is sent', ann.view().lists.get(L).shared === 'me');
  await ann.sync();
  await ann.edit([{ type: 'item', target: old, set: { deleted: true } }]);
  check('its maker keeps it, as Just me', await has(ann, L) && ann.lists.get(L).shared === 'me', ann.lists.get(L));
  check('nobody else gets it', !await has(ben, L) && !await has(phone('Ben'), L));

  // Someone it is not shared with, trying its ids anyway: the same answers as for a list that does not exist.
  const tries = list => [op('list', list, { name: 'x' }), op('list', list, { archived: true }), op('item', id(), { text: 'in' }, { create: true, list })];
  const answer = async ops => { const r = await send('Ben', ops); return JSON.stringify([r.results.map(({ id: _, ...x }) => x), r.lists.length, r.items.length]); };
  check('a guessed list looks like one that is not there', await answer(tries(L)) === await answer(tries(id())), await answer(tries(L)));
  const onItem = item => [op('item', item, { done: true }), op('item', item, { deleted: false }, { undoes: id() }), op('item', item, { deleted: true }, { only_if_done: true })];
  check('and so does a guessed item', await answer(onItem(milk)) === await answer(onItem(id())), await answer(onItem(milk)));
  for (const [path, more] of [['lists/sharing', {}], ['lists/share', { with: 'everyone' }]]) {
    const [real, none] = await Promise.all([L, id()].map(i => call(s, path, { id: i, ...more }, tokens.Ben)));
    check(`${path} gives nothing away`, real.status === 404 && real.message === none.message && real.error === none.error && !JSON.stringify(real).includes('Presents'), real);
  }
  check('and nothing was changed', await has(ann, L) && ann.items.get(milk).done === false && ann.lists.get(L).name === 'Presents' && ann.items.size === 3);

  // Chosen people.
  check('the maker can share it', (await share('Ann', L, [who.Ben])).ok);
  check('the chosen person gets all of it, older items too', await has(ben, L) && ben.items.size === 3 && ben.lists.get(L).shared === 'chosen', [...ben.items.values()]);
  check('the others do not', !await has(cat, L));
  await ann.sync();
  check('the maker’s phone hears it is shared', ann.lists.get(L).shared === 'chosen');
  await ben.edit([{ type: 'item', target: milk, set: { done: true } }, { type: 'list', target: L, set: { name: 'Gifts' } }]);
  await ben.sync(); await ann.sync();
  check('and can change everything else in it', ann.items.get(milk).done && ann.lists.get(L).name === 'Gifts');
  const seen = await call(s, 'lists/sharing', { id: L }, tokens.Ben);
  check('they see who it is shared with, but cannot change that', seen.shared === 'chosen' && seen.maker === 'Ann' && seen.can_change === false
    && seen.people.map(p => p.name).join() === 'Ann,Ben' && (await share('Ben', L, 'everyone')).status === 403, seen);
  const choice = await call(s, 'lists/sharing', { id: L }, tokens.Ann);
  check('the maker sees everyone to choose from', choice.can_change && JSON.stringify(choice.people.map(p => [p.name, p.sees])) === '[["Ann",true],["Ben",true],["Cat",false]]', choice);
  check('nonsense is refused', (await share('Ann', L, 'nobody')).status === 422 && (await share('Ann', L, [7])).status === 422);

  // The maker may let the others add people. They can do nothing else to who sees it.
  const set = (n, more) => call(s, 'lists/share', { id: L, ...more }, tokens[n]), add = (n, list, people) => call(s, 'lists/add-people', { id: list, people }, tokens[n]), page = n => call(s, 'lists/sharing', { id: L }, tokens[n]);
  check('until the maker allows it nobody else can add people', choice.others_add === false && seen.can_add === null && (await add('Ben', L, [who.Cat])).status === 403 && !await has(cat, L));
  check('nor allow it themselves', (await set('Ben', { others_add: true })).status === 403 && (await page('Ann')).others_add === false);
  check('nonsense is refused there too', (await set('Ann', { others_add: 'yes' })).status === 422 && (await set('Ann', {})).status === 422 && (await add('Ann', L, [])).status === 422 && (await add('Ann', L, 'everyone')).status === 422);
  check('the maker allows it, and who sees it stays', (await set('Ann', { others_add: true })).ok && JSON.stringify((await page('Ann')).people.map(p => p.sees)) === '[true,true,false]');
  const may = await page('Ben');
  check('then the others see whom they can add, apart from who is on it', JSON.stringify(may.can_add) === JSON.stringify([{ id: who.Cat, name: 'Cat' }]) && may.people.map(p => p.name).join() === 'Ann,Ben' && may.can_change === false, may);
  check('someone who is not on it still learns and does nothing', (await add('Cat', L, [who.Cat])).status === 404 && (await page('Cat')).status === 404);
  check('one of them adds someone, who gets all of it', (await add('Ben', L, [who.Cat, 'nobody'])).ok && await has(cat, L) && [...cat.items.values()].filter(i => i.list === L).length === 3);
  check('and everyone on it sees who was added', (await page('Ann')).people.every(p => p.sees) && (await page('Ben')).people.map(p => p.name).join() === 'Ann,Ben,Cat' && (await page('Ben')).can_add.length === 0);
  check('they can take nobody off, nor share it with everyone', (await share('Ben', L, [who.Ben])).status === 403 && (await share('Ben', L, 'everyone')).status === 403 && (await share('Ben', L, 'me')).status === 403);
  await set('Ann', { others_add: true }); check('saving only the switch keeps someone added meanwhile', await has(cat, L));
  await share('Ann', L, 'me'); await share('Ann', L, [who.Ben]);
  check('Just me turns it off', (await page('Ann')).others_add === false && (await add('Ben', L, [who.Cat])).status === 403 && !await has(cat, L));

  // Sharing changes while a phone is offline with unsent edits, there and in another list.
  const own = id();
  await ben.edit([{ type: 'list', target: own, create: true, set: { name: 'Ben’s' } }]); await ben.sync();
  await ben.edit([{ type: 'item', target: id(), create: true, list: L, set: { text: 'Scarf' } }, { type: 'item', target: eggs, set: { text: 'Brown eggs' } },
    { type: 'item', target: id(), create: true, list: own, set: { text: 'Nails' } }]);
  await share('Ann', L, 'me');
  check('taken away: gone from that phone, items and all', !await has(ben, L));
  check('the unsent edits to it are shown as not saved', JSON.stringify(ben.lost().map(e => [e.about.list, e.set.text])) === '[["Gifts","Scarf"],["Gifts","Brown eggs"]]', ben.lost());
  check('and those to other lists arrive', ben.waiting.length === 0 && [...ben.items.values()].map(i => i.text).join() === 'Nails');
  await ann.sync();
  check('nothing of it reached the list', ann.items.size === 3 && ann.items.get(eggs).text === 'Eggs');
  await share('Ann', L, [who.Ben]);
  check('given again: all of it is back', await has(ben, L) && [...ben.items.values()].filter(i => i.list === L).length === 3);
  await ann.sync(); await share('Ann', L, 'me'); await ann.edit([{ type: 'item', target: eggs, set: { text: 'Six eggs' } }]); await ann.sync(); await share('Ann', L, [who.Ben]); await ben.sync();
  check('taken and given while the phone was away: up to date', ben.items.get(eggs).text === 'Six eggs');

  // Giving access sends the items again. Phones that had them must not mark them as just changed.
  let news = []; ann.onchange = ids => news.push(...ids);
  await share('Ann', L, 'everyone'); await ann.sync();
  check('sharing marks no item as changed', news.length === 0, news);
  await ben.edit([{ type: 'item', target: eggs, set: { done: true } }]); await ben.sync(); await ann.sync();
  check('a real change by someone else is still marked', news.join() === eggs, news);

  // Everyone, and people who join or leave.
  check('shared with everyone: everyone gets it', await has(cat, L) && cat.lists.get(L).shared === 'everyone');
  tokens.Dan = await person(s, 'Dan');
  check('also someone who joins later', await has(phone('Dan'), L));
  await ann.edit([{ type: 'list', target: L, set: { archived: true } }]); await ann.sync(); await share('Ann', L, [who.Ben]);
  check('an archived list is private in the same way', !await has(cat, L) && !await has(phone('Cat'), L) && await has(ben, L));
  const only = id(), both = id();
  for (const l of [only, both]) await cat.edit([{ type: 'list', target: l, create: true, set: { name: 'Cat’s' } }]);
  await cat.sync(); await share('Cat', both, [who.Ann, who.Ben]);
  await call(s, 'people/remove', { id: who.Cat }, tokens.Ann);
  check('the maker was removed: a list only they could see stays hidden', !await has(ann, only) && (await share('Ann', only, 'everyone')).status === 404);
  check('the admin can change who sees a list they have', (await share('Ann', both, 'me')).ok && await has(ann, both) && !await has(ben, both) && ann.lists.get(both).shared === 'me');
  const oldCat = tokens.Cat; tokens.Cat = await person(s, 'cat');
  const back = phone('Cat');
  check('invited again: their own lists are back', await has(back, only) && await has(back, both), [...back.lists.values()]);
  check('and nobody else’s', !await has(back, L));
  check('their old sign-in stays ended', (await call(s, 'sync', {}, oldCat)).status === 401);

  // Removed and invited again: a list that went back to Just me meanwhile stays that way.
  const diary = id();
  await ann.edit([{ type: 'list', target: diary, create: true, set: { name: 'Diary' } }]); await ann.sync(); await share('Ann', diary, [who.Cat]);
  await call(s, 'people/remove', { id: who.Cat }, tokens.Ann); await ann.sync();
  check('after a removal the list says Just me', ann.lists.get(diary).shared === 'me');
  await ann.edit([{ type: 'item', target: id(), create: true, list: diary, set: { text: 'Secret' } }]); await ann.sync();
  tokens.Cat = await person(s, 'Cat');
  const again = phone('Cat');
  check('and inviting them again does not show it to them', !await has(again, diary) && await has(again, only) && (await call(s, 'lists/sharing', { id: diary }, tokens.Ann)).shared === 'me');

  // A list from before this version is shared with everyone, and its maker can change that.
  const before = id();
  await send('Ben', [op('list', before, { name: 'Before' }, { create: true })]);
  runPhp(`InkLists\\Db::open(getenv('DB'))->exec("DELETE FROM list_people WHERE list_id = '${before}'; UPDATE lists SET audience = 'everyone' WHERE id = '${before}'");`, { DB: s.db });
  check('an older list stays shared until its maker changes it', await has(ann, before) && (await share('Ann', before, 'me')).status === 403 && (await share('Ben', before, 'me')).ok && !await has(ann, before) && await has(ben, before));

  // --- The screens. ---
  const ok = async (name, work) => { try { await work(); check(name, true); } catch (e) { check(name, false, String(e).slice(0, 400)); } };
  const must = it => { if (!it) throw new Error('not so'); };
  const open = async (browser, name, options) => {
    const p = await (await browser.newContext({ baseURL: s.url, ...options })).newPage();
    p.setDefaultTimeout(9000); p.on('pageerror', e => errors.push(String(e)));
    await p.goto('/'); await p.getByLabel('Username', { exact: true }).fill(name); await p.getByLabel('Password', { exact: true }).fill(`${name}-password`);
    await p.getByRole('button', { name: 'Sign in' }).click(); await p.getByRole('heading', { name: 'Lists', exact: true }).waitFor();
    return p;
  };
  const iphone = { ...devices['iPhone 15'], colorScheme: 'light' }, big = { viewport: { width: 1280, height: 800 }, colorScheme: 'light' };
  const mine = await open(safari, 'Ann', iphone), his = await open(edge, 'Ben', big);
  const go = (p, name) => p.getByRole('button', { name }).click();
  await mine.getByLabel('New list').fill('Birthday'); await mine.getByLabel('New list').press('Enter');
  await ok('a new list says only you can see it', () => mine.getByText('Only you can see this list').waitFor());
  await mine.getByLabel('Add an item').fill('Cake'); await mine.getByLabel('Add an item').press('Enter');
  const sharing = async p => { await go(p, 'List settings'); await p.locator('dialog').getByRole('button', { name: /^Shared with/ }).click(); };
  await sharing(mine);
  await ok('the sharing page shows the choice', async () => { await mine.getByRole('heading', { name: 'Shared with' }).waitFor(); await mine.getByRole('radio', { name: /^Just me/, checked: true }).waitFor(); });
  check('the names wait until Chosen people is picked', !await mine.getByRole('checkbox', { name: 'Ben' }).isVisible());
  await mine.getByRole('radio', { name: /^Chosen people/ }).tap();
  await mine.getByRole('checkbox', { name: 'Ben' }).tap();
  const boxes = await mine.locator('.pick').evaluateAll(l => l.filter(e => e.offsetParent).map(e => e.getBoundingClientRect().height));
  check('every choice is big enough to tap', boxes.length === 7 && boxes.every(b => b >= 44), boxes);
  const both4 = async (p, name) => { for (const c of ['light', 'dark']) { await p.emulateMedia({ colorScheme: c }); await p.screenshot({ path: `${shots}/${name}-${c}.png` }); } await p.emulateMedia({ colorScheme: 'light' }); };
  await both4(mine, '10-sharing-phone');
  await mine.setViewportSize(big.viewport); await both4(mine, '10-sharing-laptop'); await mine.setViewportSize(iphone.viewport);
  await go(mine, 'Save');
  await ok('saving goes back to the list, which says so', () => mine.getByText('Saved. Shared with: Chosen people').waitFor());
  await both4(mine, '11-shared-list-phone');
  await ok('it appears for the chosen person', () => go(his, /^Birthday/));
  await sharing(his);
  await ok('who can read who sees it', () => his.getByText('Ann made this list. You can’t change who sees it.').waitFor());
  check('and change nothing', await his.getByRole('radio').count() === 0 && await his.getByRole('button', { name: 'Save' }).count() === 0 && (await his.locator('#screen li').allInnerTexts()).join() === 'Ann,Ben');
  await both4(his, '12-sharing-read-only-laptop');
  await go(his, 'Back to list'); await his.getByRole('checkbox', { name: 'Cake' }).waitFor();
  // Ann lets the others add people, and Ben adds Cat.
  await sharing(mine); await mine.getByRole('checkbox', { name: /^They can add people too/ }).tap(); await both4(mine, '16-others-add-phone'); await go(mine, 'Save');
  await ok('the maker lets the others add people', () => mine.getByText('Saved. Shared with: Chosen people').waitFor());
  await sharing(mine); await mine.getByRole('checkbox', { name: /^They can add people too/, checked: true }).waitFor(); // open while Ben adds someone
  await sharing(his); await ok('who then get names to choose from', () => his.getByText('You can add people to it, but not take anyone off.').waitFor());
  await go(his, 'Add'); await ok('and are told to choose', () => his.getByText('Choose at least one person.').waitFor());
  await his.locator('.pick').filter({ hasText: 'Cat' }).click(); await both4(his, '17-add-people-laptop'); await his.getByRole('button', { name: 'Add', exact: true }).click();
  await ok('it says who was added', () => his.getByText('Added Cat.').waitFor());
  await go(mine, 'Save'); await mine.getByText('Saved. Shared with: Chosen people').waitFor(); await sharing(his);
  await ok('and a Save by the maker, who had not seen that, keeps Cat', async () => { await his.locator('#screen li').filter({ hasText: 'Cat' }).waitFor(); });
  const day = (await call(s, 'sync', {}, tokens.Ann)).lists.find(l => l.name === 'Birthday').id, lets = async () => (await call(s, 'lists/sharing', { id: day }, tokens.Ann)).others_add;
  await sharing(mine); await mine.getByRole('checkbox', { name: /^They can add people too/, checked: true }).waitFor(); await call(s, 'lists/share', { id: day, others_add: false }, tokens.Ann);
  await go(mine, 'Save'); await mine.getByText('Saved. Shared with: Chosen people').waitFor(); check('nor does it put the switch back that was changed on another device', await lets() === false); await call(s, 'lists/share', { id: day, others_add: true }, tokens.Ann);
  await his.getByRole('checkbox').first().check(); let asked = 0; his.once('dialog', d => { asked++; d.accept(); }); await go(his, 'Back to list'); await his.getByRole('checkbox', { name: 'Cake' }).waitFor();
  check('leaving with someone ticked asks first', asked === 1);
  await sharing(mine); await mine.getByRole('radio', { name: /^Just me/ }).tap(); await go(mine, 'Save');
  await ok('taken away while open: the screen says so', () => his.getByText('It may be new, or no longer shared with you.').waitFor());
  await go(his, 'All lists'); check('and it is gone from the lists', await his.getByRole('button', { name: /^Birthday/ }).count() === 0);
  await mine.getByText('Saved. Shared with: Just me').waitFor(); await sharing(mine); await mine.getByRole('radio', { name: /^Everyone/ }).waitFor();
  await mine.context().setOffline(true); await mine.getByRole('radio', { name: /^Everyone/ }).tap(); await go(mine, 'Save');
  await ok('without a signal it says so and keeps the choice', async () => { await mine.getByText('There is no connection.').waitFor(); await mine.getByRole('radio', { name: /^Everyone/, checked: true }).waitFor(); });
  await mine.context().setOffline(false); await go(mine, 'Save');
  await ok('and works once there is one', () => mine.getByText('Saved. Shared with: Everyone').waitFor());

  // Ben may not invite anyone, until Ann allows it.
  await his.goto('/#/'); await his.getByLabel('New list').fill('Shed'); await his.getByLabel('New list').press('Enter');
  await his.getByText('Only you can see this list').waitFor(); await sharing(his);
  await ok('someone who cannot invite is told whom to ask', () => his.getByText('Ask the person who runs your family’s InkLists to invite them.').waitFor());
  check('and gets no Invite button', await his.getByRole('button', { name: 'Invite someone' }).count() === 0);
  await his.goto('/#/settings'); await his.getByRole('heading', { name: 'Signed-in devices' }).waitFor();
  check('nor an invite box', await his.getByLabel('Username for someone new').count() === 0);
  let failed = 0; await his.route('**/api/v1/devices', r => failed++ ? r.continue() : r.abort());
  await mine.goto('/#/settings'); await go(mine, 'Manage Ben');
  await ok('the admin sees that Ben cannot invite', () => mine.getByRole('button', { name: /^Can invite other people: No/ }).waitFor());
  await both4(mine, '13-can-invite-phone');
  await go(mine, /^Can invite other people: No/);
  await ok('allows it, and is told so', () => mine.getByText('Ben can now invite other people, in Settings.').waitFor());
  await go(mine, 'Manage Ben'); await ok('and the menu says Yes', () => mine.getByRole('button', { name: /^Can invite other people: Yes/ }).waitFor()); await go(mine, 'Close');
  await ok('the invite box comes up in the Settings Ben has open', () => his.getByLabel('Username for someone new').waitFor({ timeout: 10000 }));
  check('it is asked for again if that fails', failed > 1);
  await call(s, 'people/can-invite', { id: who.Ben, on: false }, tokens.Ann);
  await ok('and goes when it is taken back', () => his.getByLabel('Username for someone new').waitFor({ state: 'detached', timeout: 10000 }));
  await call(s, 'people/can-invite', { id: who.Ben, on: true }, tokens.Ann); await his.getByLabel('Username for someone new').waitFor({ timeout: 10000 });
  await his.getByLabel('Username for someone new').fill('Half a na'); for (const _ of [1, 2]) await his.waitForResponse(r => r.url().endsWith('/sync'));
  check('what is typed there stays', await his.getByLabel('Username for someone new').inputValue() === 'Half a na');
  await his.goto('/#/'); await go(his, /^Shed/); await sharing(his); await go(his, 'Invite someone');
  await ok('Ben gets the invite box from the sharing page', () => his.getByLabel('Username for someone new').waitFor());
  check('and nothing else of the admin’s', await his.getByRole('button', { name: /^Manage/ }).count() === 0 && await his.getByRole('heading', { name: 'People' }).count() === 0);
  await both4(his, '14-invite-box-laptop');
  await his.getByLabel('Username for someone new').fill('Cat'); await call(s, 'people/remove', { id: who.Cat }, tokens.Ann); await his.getByRole('button', { name: 'Invite', exact: true }).click();
  await ok('a removed person’s name is refused in words, and stays typed in', async () => { await his.getByText('Someone with that username was removed.').waitFor(); must(await his.getByLabel('Username for someone new').inputValue() === 'Cat'); });
  await his.getByLabel('Username for someone new').fill('Fay'); await his.getByRole('button', { name: 'Invite', exact: true }).click();
  await ok('a new person gets an invite link', () => his.getByRole('heading', { name: 'Invite for Fay' }).waitFor());
  check('and Ben is told how to get it again', (await his.locator('dialog').innerText()).includes('invite the same username again for a new link'));
  await both4(his, '15-invite-laptop');
  check('the link is Fay’s', (await call(s, 'invite/check', { invite: inviteOf(await his.locator('dialog code').innerText()) })).name === 'Fay');
  const link = async () => inviteOf(await his.locator('dialog code').innerText()), lost = await link();
  await his.mouse.click(5, 5); await his.locator('dialog').waitFor({ state: 'hidden' }); await his.waitForTimeout(700); // a stray click beside it
  await his.getByLabel('Username for someone new').fill('Fay'); await his.getByRole('button', { name: 'Invite', exact: true }).click();
  await ok('after a stray click the same name gives a new link', async () => { await his.getByRole('heading', { name: 'Invite for Fay' }).waitFor(); must(await link() !== lost && (await call(s, 'invite/check', { invite: await link() })).name === 'Fay'); });
  await go(his, 'Close');
  check('no screen reported an error', errors.length === 0, errors);
  check('the server logged no errors', !/inklists:|Fatal|Warning|Deprecated/.test(s.log()), s.log().match(/.*(inklists:|Fatal|Warning|Deprecated).*/g));
} catch (e) { check('the walk-through finished', false, String(e.stack).slice(0, 700)); } finally { await Promise.all([safari.close(), edge.close()]); await s.stop(); }
finish('sharing');
