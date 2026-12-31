// node tests/doubletap.mjs [phone|laptop], or both one after the other.
// Many people double-click everything. The second click must not land on what the first one opened, closed or moved.
import { webkit, chromium, devices } from 'playwright';
import { startServer, person, call, check, finish, id } from './lib.mjs';

const s = await startServer(), errors = [], browsers = [];
try {
  const ann = await person(s, 'Ann', true); for (const n of ['Ben', 'Cat', 'Dan']) await person(s, n);
  const send = ops => call(s, 'sync', { epoch: '', cursor: 0, now: Date.now(), ops: ops.map(o => ({ id: id(), made_at: Date.now(), base: 0, ...o })) }, ann);
  let made = Date.now() - 1e6;
  const list = async (name, ...texts) => { const l = id(); await send([{ type: 'list', target: l, create: true, set: { name }, made_at: made++ }, ...texts.map(text => ({ type: 'item', target: id(), create: true, list: l, set: { text }, made_at: made++ }))]); return l; };
  const state = async l => { const r = await send([]); return r.items.filter(i => i.list === l).sort((a, b) => a.created_at - b.created_at).map(i => `${i.text}${i.done ? ' done' : ''}${i.deleted ? ' removed' : ''}`).join() + (r.lists.find(x => x.id === l).archived ? ' ARCHIVED' : ''); };
  /** The answer, once it is there; sending it may take a moment. */
  const settled = async (l, want) => { let is; for (let i = 0; i < 30 && (is = await state(l)) !== want; i++) await new Promise(r => setTimeout(r, 100)); return is; };
  for (const [kind, options, view, on] of [[webkit, {}, devices['iPhone 15'], 'phone'], [chromium, { channel: 'msedge' }, { viewport: { width: 1280, height: 800 } }, 'laptop']].filter(k => !process.argv[2] || k[3] === process.argv[2])) {
    browsers.push(await kind.launch(options));
    const p = await (await browsers.at(-1).newContext({ ...view, baseURL: s.url, serviceWorkers: 'block' })).newPage(); p.setDefaultTimeout(9000); p.on('pageerror', e => errors.push(String(e)));
    await p.goto('/'); await p.getByLabel('Username', { exact: true }).fill('Ann'); await p.getByLabel('Password', { exact: true }).fill('Ann-password'); await p.getByRole('button', { name: 'Sign in' }).click(); await p.getByRole('heading', { name: 'Lists', exact: true }).waitFor();
    // Two quick taps at one place, or more, as a phone or a mouse sends them.
    const twice = async (what, gap = 90, taps = 2) => {
      await what.scrollIntoViewIfNeeded(); const b = await what.boundingBox(), x = b.x + Math.min(b.width / 2, 120), y = b.y + b.height / 2;
      if (on === 'phone') { for (let i = 0; i < taps; i++) { await p.touchscreen.tap(x, y); await p.waitForTimeout(gap); } } else { await p.mouse.move(x, y); for (let clickCount = 1; clickCount <= taps; clickCount++) { await p.mouse.down({ clickCount }); await p.mouse.up({ clickCount }); await p.waitForTimeout(gap); } }
      await p.waitForTimeout(600);
    };
    const button = (name, exact = true) => p.getByRole('button', { name, exact }), item = t => p.getByRole('checkbox', { name: t, exact: true });
    const go = async (l, wait) => { await p.evaluate(h => { location.hash = h; }, l ? `#/list/${l}` : '#/'); await wait.waitFor(); await p.waitForTimeout(500); };

    for (const n of [1, 2, 3, 4]) await list(`Other ${n}`, 'x'); // more rows to open below
    const short = await list(`Short ${on}`, 'Milk'), long = await list(`Long ${on}`, 'a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7', 'a8');
    await go(short, item('Milk')); await twice(button('List settings'));
    check(`${on}: List settings opens the menu, and archives nothing`, await state(short) === 'Milk' && await p.locator('dialog').getByText('Archive list').isVisible(), await state(short));
    await button('Close').click(); await p.waitForTimeout(500);
    await go(null, button(new RegExp(`^Short ${on}`))); const rows = await p.locator('#screen li').count();
    for (let i = 0; i < rows; i++) { const row = p.locator('#screen li button').nth(i), name = await row.locator('span').first().innerText(); await twice(row); check(`${on}: “${name}” opens its list`, await p.locator('h1').innerText() === name && /^#.list/.test(await p.evaluate(() => location.hash))); await go(null, button(new RegExp(`^Short ${on}`))); }
    check(`${on}: and completes nothing in it`, await state(long) === 'a1,a2,a3,a4,a5,a6,a7,a8' && await state(short) === 'Milk', [await state(long), await state(short)]);
    await go(long, item('a1')); await p.getByRole('button', { name: 'Edit a1', exact: true }).click(); await p.waitForTimeout(500); await twice(p.locator('dialog').getByRole('button', { name: 'Remove' }), 140);
    check(`${on}: Remove removes one item and touches no other`, await settled(long, 'a1 removed,a2,a3,a4,a5,a6,a7,a8') === 'a1 removed,a2,a3,a4,a5,a6,a7,a8', await state(long));
    await twice(button('Undo')); check(`${on}: Undo opens nothing`, await settled(long, 'a1,a2,a3,a4,a5,a6,a7,a8') === 'a1,a2,a3,a4,a5,a6,a7,a8' && !await p.locator('dialog').isVisible(), await state(long));
    await button('Edit a2').click(); await p.locator('dialog textarea').fill('b2'); await p.waitForTimeout(500); await twice(p.locator('dialog').getByRole('button', { name: 'Save' }), 140);
    check(`${on}: Save completes nothing`, await settled(long, 'a1,b2,a3,a4,a5,a6,a7,a8') === 'a1,b2,a3,a4,a5,a6,a7,a8', await state(long));
    await item('a1').click(); await p.waitForTimeout(100); await item('a1').click(); await p.waitForTimeout(1200); // where nothing was opened or closed, both count
    check(`${on}: two taps on one item still complete it and take that back`, await settled(long, 'a1,b2,a3,a4,a5,a6,a7,a8') === 'a1,b2,a3,a4,a5,a6,a7,a8', await state(long));
    // What moves into place under the finger is not touched either.
    await p.getByLabel('Add an item').click(); check(`${on}: a tap in a box is no burst`, await p.getByLabel('Add an item').evaluate(e => e === document.activeElement));
    await item('a7').click(); await item('a8').click(); await p.waitForTimeout(2600); await button('Show completed').click(); await p.waitForTimeout(600); await twice(item('a8'), 140);
    check(`${on}: un-completing one item leaves the next one completed`, await settled(long, 'a1,b2,a3,a4,a5,a6,a7 done,a8') === 'a1,b2,a3,a4,a5,a6,a7 done,a8', await state(long));
    await button('Hide completed').click();
    for (const t of ['a3', 'a4']) { await button(`Edit ${t}`).click(); await p.waitForTimeout(500); await p.locator('dialog').getByRole('button', { name: 'Remove' }).click(); await item(t).waitFor({ state: 'detached' }); await p.waitForTimeout(500); }
    await p.evaluate(h => { location.hash = h; }, `#/removed/${long}`); await button('Restore a4').waitFor(); await p.waitForTimeout(500); await twice(button('Restore a4'), 140);
    check(`${on}: Restore restores one item`, await settled(long, 'a1,b2,a3 removed,a4,a5,a6,a7 done,a8') === 'a1,b2,a3 removed,a4,a5,a6,a7 done,a8', await state(long));
    await send([{ type: 'list', target: long, set: { archived: true } }]); await go(long, button('Bring back')); await twice(button('Bring back'), 140);
    check(`${on}: Bring back opens nothing`, !(await settled(long, 'a1,b2,a3 removed,a4,a5,a6,a7 done,a8')).includes('ARCHIVED') && !await p.locator('dialog').isVisible(), await state(long));
    await go(short, item('Milk')); await twice(button('List settings'), 140, 3);
    check(`${on}: three taps on List settings leave the menu open`, await p.locator('dialog').getByText('Archive list').isVisible() && await state(short) === 'Milk', await state(short));
    await button('Close').click(); await p.waitForTimeout(500);
    // The app looks for news every few seconds and draws again. A tap that is under way at that moment still counts.
    const held = async words => { await words.scrollIntoViewIfNeeded(); const b = await words.boundingBox(); await p.mouse.move(b.x + b.width / 2, b.y + b.height / 2); await p.mouse.down(); await p.waitForResponse(/api.v1.sync/); await p.waitForTimeout(300); await p.mouse.up(); await p.waitForTimeout(600); };
    await go(null, button(new RegExp(`^Long ${on}`))); await held(p.getByText(`Long ${on}`, { exact: true }));
    check(`${on}: a tap on a list opens it, also while the app looks for news`, await p.locator('h1').innerText() === `Long ${on}`, await p.locator('h1').innerText());
    await go(long, button('Show completed')); await held(button('Show completed')); check(`${on}: so does a tap on Show`, await button('Hide completed').isVisible());
    // Whatever moves the page, a tap at that instant was meant for what was there before: it touches nothing else.
    const jumps = await list(`Jumps ${on}`, 'c1', 'c2', 'c3', 'c4', 'c5'), all = 'c1,c2,c3,c4,c5'; let c0;
    const aim = async (what, until, why, want) => {
      await p.waitForTimeout(600); const b = await what.boundingBox(), x = b.x + 100, y = b.y + b.height / 2; if (on === 'laptop') await p.mouse.move(x, y);
      await until(); if (on === 'phone') await p.touchscreen.tap(x, y); else { await p.mouse.down(); await p.mouse.up(); }
      await p.waitForTimeout(500); await p.unroute('**/api/v1/sync'); await p.locator('#status').waitFor({ state: 'hidden' }); check(`${on}: ${why}`, await settled(jumps, want) === want, await state(jumps));
    };
    const moves = (what, how) => what.evaluate((e, y) => new Promise((r, no) => { const end = performance.now() + 9000, look = () => Math.abs(e.getBoundingClientRect().top - y) > 9 ? r() : performance.now() > end ? no(new Error('nothing moved')) : requestAnimationFrame(look); look(); }), how);
    const whenMoved = (what, cause) => async () => { const y = (await what.boundingBox()).y; await cause(); await moves(what, y); };
    const down = () => p.route('**/api/v1/sync', r => r.abort());
    await go(jumps, item('c3')); await aim(item('c3'), whenMoved(item('c3'), down), 'a tap just as the signal goes completes no other item', all);
    await down(); await p.locator('#status').waitFor(); await aim(item('c4'), whenMoved(item('c4'), () => p.unroute('**/api/v1/sync')), 'nor just as it comes back', all);
    await send([{ type: 'item', target: c0 = id(), create: true, list: jumps, set: { text: 'c0' }, made_at: 1e12 }]); await item('c0').waitFor(); await send([{ type: 'item', target: c0, set: { deleted: true } }]); await item('c0').waitFor({ state: 'detached' });
    await aim(item('c2'), whenMoved(item('c2'), () => send([{ type: 'item', target: c0, set: { deleted: false } }])), 'nor just as someone puts an item back', `c0,${all}`);
    await item('c2').click(); await p.waitForTimeout(1000); check(`${on}: a moment later it counts`, await settled(jumps, 'c0,c1,c2 done,c3,c4,c5') === 'c0,c1,c2 done,c3,c4,c5', await state(jumps));
    // The message with Undo comes and goes by itself, over the items.
    const hit = (x, y) => on === 'phone' ? p.touchscreen.tap(x, y) : p.mouse.click(x, y), undo = p.locator('#toast button');
    const many = Array.from({ length: 14 }, (_, n) => `m${n}`), over = await list(`Over ${on}`, ...many), only = many.join().replace('m0', 'm0 done');
    await go(over, item('m0')); await item('m0').click(); await undo.waitFor(); await p.waitForTimeout(1200); let b = await undo.boundingBox();
    await p.waitForFunction(() => document.getElementById('toast').hidden); await hit(b.x + 6, b.y + b.height / 2); await p.waitForTimeout(1000);
    check(`${on}: a tap on Undo just as it goes completes nothing under it`, await settled(over, only) === only, await state(over));
    await item('m1').click(); await undo.waitFor(); await hit(b.x + b.width / 2, b.y + b.height / 2); await p.waitForTimeout(1000);
    check(`${on}: a tap on an item just as Undo comes over it undoes nothing`, await settled(over, only.replace('m1', 'm1 done')) === only.replace('m1', 'm1 done'), await state(over));
    await undo.click(); check(`${on}: a moment later Undo works`, await settled(over, only) === only, await state(over));
    // Saving who sees a list can take a while, and people press again. The list that then comes is not touched.
    await go(null, button(new RegExp(`^Over ${on}`))); await p.evaluate(h => { location.hash = h; }, `#/sharing/${over}`); await button('Save').waitFor(); await p.waitForTimeout(500);
    await p.route('**/lists/share', async r => { await new Promise(f => setTimeout(f, 900)); await r.continue(); });
    await p.evaluate(() => { window.came = false; addEventListener('hashchange', () => { window.came = true; }, { once: true }); });
    b = await button('Save').boundingBox(); await hit(b.x + 30, b.y + b.height / 2); await p.waitForFunction(() => window.came); await hit(b.x + 30, b.y + b.height / 2); await p.waitForTimeout(1000);
    check(`${on}: pressing Save again just as the list comes completes nothing in it`, await item('m1').isVisible() && await settled(over, only) === only, await state(over));
    // A notice pushes the choices of who sees a list down: another one must not be chosen.
    await p.evaluate(h => { location.hash = h; }, `#/sharing/${over}`); await button('Save').waitFor(); await p.getByRole('radio', { name: /^Chosen/ }).check(); await p.waitForTimeout(500);
    const picked = () => p.locator('.pick').evaluateAll(l => l.filter(e => e.firstChild.checked).map(e => e.innerText.split('\n')[0]).join());
    b = await p.locator('.names .pick').filter({ hasText: 'Dan' }).boundingBox();
    await p.evaluate(list => new Promise(r => { const q = indexedDB.open('inklists', 1); q.onsuccess = () => { const t = q.result.transaction('waiting', 'readwrite'), i = () => crypto.randomUUID?.() ?? `${Math.random()}-lost-item`; t.objectStore('waiting').add({ id: i(), type: 'item', target: i(), create: true, list, set: { text: 'Rope' }, made_at: Date.now(), base: 0 }); t.oncomplete = () => { q.result.close(); r(); }; }; }), id());
    await p.waitForFunction(() => !document.getElementById('lost').hidden); await hit(b.x + 60, b.y + b.height / 2); await p.waitForTimeout(300);
    check(`${on}: a tap on a person just as a notice comes chooses nobody else`, await picked() === 'Chosen people', await picked());
    await p.locator('#lost button').click(); await p.locator('#lost').waitFor({ state: 'hidden' }); await p.waitForTimeout(500); await hit(b.x + 60, b.y + b.height / 2); check(`${on}: and a moment later it counts`, await picked() === 'Chosen people,Dan', await picked());
    p.once('dialog', d => d.accept()); await button('Back to list').click(); await p.waitForTimeout(500);
    // Settings did not load: pressing Try again once more, while it loads, must not sign this device out.
    await p.route('**/api/v1/devices', r => r.abort()); await p.evaluate(() => { location.hash = '#/settings'; }); await button('Try again').waitFor(); await p.waitForTimeout(500);
    await p.unroute('**/api/v1/devices'); await p.route('**/api/v1/devices', async r => { await new Promise(f => setTimeout(f, 1500)); await r.continue(); });
    b = await button('Try again').boundingBox(); for (const _ of [1, 2]) { await hit(b.x + 40, b.y + b.height / 2); await p.waitForTimeout(600); }
    await p.waitForTimeout(2500); check(`${on}: Try again in Settings, pressed again, does not sign out`, await button('Sign out of this device').isVisible());
  }
  check('no screen reported an error', errors.length === 0, errors);
} catch (e) { check('the walk-through finished', false, String(e.stack).slice(0, 700)); } finally { await Promise.all(browsers.map(b => b.close())); await s.stop(); }
finish(`double tap${process.argv[2] ? `, ${process.argv[2]}` : ''}`);
