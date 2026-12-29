// How it looks and feels under a finger: the highlight, the arrows, the blue, and every text size an iPhone can be set to.
import { mkdirSync, readFileSync } from 'node:fs';
import { webkit, chromium, devices } from 'playwright';
import { startServer, admin, inviteOf, check, finish, root, unhurried } from './lib.mjs';

const s = await startServer(), errors = [], shots = `${root}/test-results`; mkdirSync(shots, { recursive: true });
const browsers = [];
const css = readFileSync(`${root}/public/static/app.css`, 'utf8');
// The part only an iPhone uses, with the size it would give there: 14 is its smallest, 17 what it starts with, 53 its largest.
const iphone = px => (css.match(/@supports \(font: -apple-system-body\)[^{]*\{([\s\S]*?\n)\}/)?.[1] ?? '').replace('font: -apple-system-body', `font-size: ${px}px`);
try {
  for (const [kind, options] of [[webkit], [chromium, { channel: 'msedge' }]]) browsers.push(await kind.launch(options).then(unhurried)); // one by one: the first is closed if the second fails
  const open = async (browser, name, options) => {
    const p = await (await browser.newContext({ baseURL: s.url, bypassCSP: true, serviceWorkers: 'block', colorScheme: 'light', ...options })).newPage();
    p.setDefaultTimeout(9000); p.on('pageerror', e => errors.push(String(e))); p.on('dialog', d => d.accept());
    await p.goto(`/#invite=${inviteOf(admin(s.db, 'add-person', name, '--admin'))}`);
    for (const l of [/^New password/, 'The same password again']) await p.getByLabel(l).fill(`${name}-password`);
    await p.getByRole('button', { name: 'Save and open my lists' }).click(); await p.getByRole('heading', { name: 'Lists', exact: true }).waitFor();
    await p.getByLabel('New list').fill('Groceries'); await p.getByLabel('New list').press('Enter'); await p.getByRole('heading', { name: 'Groceries' }).waitFor();
    for (const t of ['Milk', 'Eggs', 'Coffee beans']) { await p.getByLabel('Add an item').fill(t); await p.getByLabel('Add an item').press('Enter'); await p.getByRole('checkbox', { name: t }).waitFor(); }
    return p;
  };
  const phone = await open(browsers[0], 'Ann', devices['iPhone 15']), laptop = await open(browsers[1], 'Bob', { viewport: { width: 1280, height: 800 } });
  const press = (p, name) => p.getByRole('button', { name, exact: true }).click();

  for (const [p, on] of [[phone, 'phone'], [laptop, 'laptop']]) {
    // ---- The highlight ----
    const felt = (steps, name = 'Eggs') => p.evaluate(async ([steps, name]) => {
      const b = [...document.querySelectorAll('button')].find(b => b.textContent === name), { x, y, width, height } = b.getBoundingClientRect(), seen = [];
      const at = { bubbles: true, cancelable: true, isPrimary: true, clientX: x + width / 2, clientY: y + height / 2 };
      let lit = false; const look = new MutationObserver(() => { lit ||= !!document.querySelector('.pressed'); }); look.observe(document.body, { subtree: true, attributes: true, childList: true });
      for (const step of steps) if (typeof step === 'number') { await new Promise(r => setTimeout(r, step)); seen.push(!!document.querySelector('.pressed')); } else b.dispatchEvent(new PointerEvent(step, at));
      look.disconnect(); return JSON.stringify([...seen, lit]);
    }, [steps, name]);
    const is = async (what, got, want) => check(`${on}: ${what}`, await got === JSON.stringify(want), await got);
    await is('a held row lights up, and stops when let go', felt(['pointerdown', 250, 'pointerup', 400]), [true, false, true]);
    await is('a quick tap shows too, and does not stay', felt(['pointerdown', 'pointerup', 0, 400]), [true, false, true]);
    await is('starting to scroll does not flash', felt(['pointerdown', 40, 'pointercancel', 300]), [false, false, false]);
    await is('scrolling after a rest takes it away', felt(['pointerdown', 250, 'pointercancel', 0]), [true, false, true]);
    await p.getByRole('checkbox', { name: 'Eggs' }).dispatchEvent('pointerdown'); await p.waitForTimeout(250);
    const row = await p.locator('li.pressed').evaluate(e => { const c = getComputedStyle(e); return [e.contains(document.querySelector('[aria-label="Edit Eggs"]')), c.backgroundColor, c.boxShadow.includes('16px'), document.documentElement.scrollWidth <= innerWidth]; });
    check(`${on}: the whole row lights up, to the edges`, String(row) === 'true,rgb(232, 232, 232),true,true', row);
    await p.screenshot({ path: `${shots}/30-pressed-${on}-light.png` });
    await p.emulateMedia({ colorScheme: 'dark' }); await p.screenshot({ path: `${shots}/30-pressed-${on}-dark.png` }); await p.emulateMedia({ colorScheme: 'light' });
    await p.evaluate(() => document.dispatchEvent(new PointerEvent('pointercancel')));

    // ---- Arrows ----
    const arrow = l => l.evaluate(e => [getComputedStyle(e, '::before').content, getComputedStyle(e, '::before').transform !== 'none', getComputedStyle(e, '::after').transform !== 'none', getComputedStyle(e).textDecorationLine].join(' '));
    const button = name => p.getByRole('button', { name, exact: true });
    const backLooks = '"" true false none';
    check(`${on}: the way back has an arrow that is not read out, and no line`, await arrow(button('All lists')) === backLooks, await arrow(button('All lists')));
    const goes = async l => (await arrow(l)).split(' ')[2] === 'true';
    check(`${on}: List settings has an arrow, items have none`, await goes(button('List settings')) && !await goes(p.getByRole('checkbox', { name: 'Milk' })));
    await press(p, 'List settings');
    const rows = await p.locator('dialog .open').evaluateAll(all => all.map(e => [e.querySelector('span').firstChild.textContent, getComputedStyle(e, '::after').transform !== 'none'].join()));
    check(`${on}: in the menu, only what leads to another page has one`, String(rows) === 'Rename list,false,Shared with,true,Restore removed items,true,Archive list,false', rows);

    // ---- Blue for words to tap ----
    const color = l => l.evaluate(e => getComputedStyle(e).color), blue = { light: 'rgb(47, 91, 135)', dark: 'rgb(156, 195, 232)' };
    for (const c of ['light', 'dark']) {
      await p.emulateMedia({ colorScheme: c });
      const got = [await color(button('Close')), await color(button('All lists').or(p.locator('.back')).first()), await color(p.locator('.bar + h1 + .link'))];
      check(`${on}, ${c}: words to tap are blue`, got.every(x => x === blue[c]), got);
      const gray = [await color(p.locator('h1')), await color(p.locator('.tick').first()), await color(p.locator('.add .main')), await color(p.locator('.pencil').first()), await p.locator('.settings').evaluate(e => getComputedStyle(e, '::after').borderTopColor)];
      check(`${on}, ${c}: everything else is not`, !gray.includes(blue[c]), gray);
    }
    await p.emulateMedia({ colorScheme: 'light' }); await press(p, 'Close');
    await press(p, 'Edit Milk'); check(`${on}: Remove stays red`, await color(button('Remove')) === 'rgb(163, 38, 42)'); await press(p, 'Remove');
    await button('Undo').waitFor(); check(`${on}: Undo keeps the color of its message`, await color(button('Undo')) === await color(p.locator('#toast'))); await press(p, 'Undo');
    await press(p, 'All lists'); check(`${on}: a list that opens has an arrow`, await goes(p.getByRole('button', { name: /^Groceries/ }))); await p.getByRole('button', { name: /^Groceries/ }).click();
  }

  // ---- Text size ----
  const size = (p, sel) => p.locator(sel).first().evaluate(e => getComputedStyle(e).fontSize);
  check('the laptop keeps the sizes it had', `${await size(laptop, '.tick')} ${await size(laptop, 'h1')} ${await size(laptop, '.add input')}` === '18px 32px 18px');
  check('only iPhones and iPads follow the text size setting', !!iphone(17) && /@supports \(font: -apple-system-body\) and \(-webkit-touch-callout: none\)/.test(css));
  await laptop.getByLabel('Add an item').fill('x'); admin(s.db, 'add-person', 'Maximiliane');
  const list = phone.url().split('/').at(-1), invite = inviteOf(admin(s.db, 'add-person', 'Priya'));
  await phone.getByRole('checkbox', { name: 'Eggs' }).tap(); await phone.getByRole('heading', { name: 'Completed (1)' }).waitFor(); await press(phone, 'Show completed');
  for (const px of [14, 17, 31, 53]) {
    const bad = [], look = async (name, inside = '#screen') => {
      const all = await phone.evaluate(([px, inside]) => {
        const out = [], edge = document.querySelector(inside).getBoundingClientRect();
        if (document.documentElement.scrollWidth > innerWidth) out.push('scrolls sideways');
        for (const e of document.querySelectorAll(`${inside} :is(button, h1, h2, p, span, small, a, code, input)`)) {
          const r = e.getBoundingClientRect(); if (!r.width) continue;
          if (r.left < edge.left - 1 || r.right > edge.right + 1 || (e.tagName !== 'INPUT' && e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).display !== 'inline')) out.push(`cut off: ${e.textContent.slice(0, 30)}`);
          if (e.tagName === 'INPUT' && !/radio|checkbox/.test(e.type) && parseFloat(getComputedStyle(e).fontSize) < 16) out.push('a box under 16px');
          // A word broken in the middle, unless it is longer than the screen is wide.
          e.normalize();
          if (e.childElementCount === 0 && e.tagName !== 'CODE' && e.firstChild) for (const w of e.textContent.matchAll(/\S+/g)) {
            const range = document.createRange(); range.setStart(e.firstChild, w.index); range.setEnd(e.firstChild, w.index + w[0].length);
            if (new Set([...range.getClientRects()].map(q => Math.round(q.top))).size > 1 && w[0].length < 11) out.push(`broken: ${w[0]}`);
          }
        }
        return out;
      }, [px, inside]);
      if (all.length) bad.push(`${name}: ${[...new Set(all)].join('; ')}`);
      if (px === 53 || px === 17) await phone.screenshot({ path: `${shots}/31-text-${px}-${name}.png` });
    };
    const to = async (page, ready) => { await phone.goto('/#/none'); await phone.goto(`/${page}`); await phone.reload(); await phone.addStyleTag({ content: iphone(px) }); await phone.getByText(ready).first().waitFor(); };
    await to('#/', 'Groceries'); await look('lists');
    await to(`#/list/${list}`, 'Eggs'); await look('list');
    check(`at ${px}, text has the size it should`, await size(phone, '.tick') === `${px + 1}px`, await size(phone, '.tick'));
    await press(phone, 'List settings'); await look('menu', '#dialog'); await press(phone, 'Close');
    await press(phone, 'Edit Milk'); await look('edit', '#dialog'); await press(phone, 'Cancel');
    await phone.getByRole('checkbox', { name: 'Milk' }).tap(); await press(phone, 'Undo').catch(() => bad.push('Undo cannot be tapped')); await phone.getByRole('checkbox', { name: 'Milk', checked: false }).waitFor(); await look('undone');
    await to(`#/sharing/${list}`, 'Chosen people'); await phone.getByText('Chosen people').tap(); await look('sharing');
    await to(`#/removed/${list}`, 'Removed items'); await look('removed');
    await to('#/settings', 'Signed-in devices'); await look('settings');
    await phone.goto('/#/none'); await phone.goto(`/#invite=${invite}`); await phone.reload(); await phone.addStyleTag({ content: iphone(px) }); await phone.getByText('Stay signed in as Ann').waitFor(); await look('invite');
    check(`at iPhone text size ${px} nothing is cut off`, bad.length === 0, bad);
  }
  check('no screen reported an error', errors.length === 0, errors);
} catch (e) { check('the walk-through finished', false, String(e.stack).slice(0, 900)); } finally { await Promise.all(browsers.map(b => b.close())); await s.stop(); }
finish('look');
