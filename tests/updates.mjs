// What someone sees right after an upgrade, on a device that still keeps the version from before.
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { webkit, chromium } from 'playwright';
import { root, startServer, call, check, finish, person, pretendMail } from './lib.mjs';

const OLD = '500868f'; // the first 0.11: it does not know links that confirm an address
const live = mkdtempSync(join(tmpdir(), 'inklists-live-'));
const git = (...args) => execFileSync('git', ['-C', root, ...args]);
for (const d of ['public', 'src', 'migrations']) cpSync(join(root, d), join(live, d), { recursive: true });
const html = join(live, 'public/static/app.html'), now = readFileSync(html, 'utf8');
const old = () => { for (const f of ['app.js', 'core.js', 'app.css', 'app.html', 'sw.js']) writeFileSync(join(live, 'public/static', f), git('show', `${OLD}:public/static/${f}`)); };
const upgrade = version => { cpSync(join(root, 'public'), join(live, 'public'), { recursive: true }); writeFileSync(html, now.replace('<html', `<html data-version="${version}"`)); };
const s = await startServer(live), mail = await pretendMail(s), browsers = [];
try {
  await mail.setUp();
  for (const [name, kind, options] of [['Safari', webkit, {}], ['Edge', chromium, { channel: 'msedge' }]]) {
    const token = await person(s, name), browser = await kind.launch(options); browsers.push(browser);
    const c = await browser.newContext({ baseURL: s.url }), p = await c.newPage(); p.setDefaultTimeout(9000);
    const job = async (what, work) => { try { await work(); check(`${name}: ${what}`, true); } catch (e) { check(`${name}: ${what}`, false, e.message.slice(0, 500)); } };
    const kept = q => q.waitForFunction(async () => { await navigator.serviceWorker.ready; return !!navigator.serviceWorker.controller; });
    old(); await p.goto('/'); await kept(p); check(`${name}: the old version is kept on the device`, (await p.evaluate(async () => (await (await fetch('/app.js')).text()))).includes('Type the code'));
    await p.close(); upgrade('new');
    await job('an emailed link works the first time', async () => {
      const sent = await call(s, 'email/change', { email: `${name}@home.test`, password: `${name}-password` }, token); if (!sent.ok) throw new Error(JSON.stringify(sent));
      const q = await c.newPage(); q.setDefaultTimeout(9000); await q.goto(mail.letters.at(-1).text.match(/^http\S+$/m)[0]);
      if (!(await q.evaluate(async () => (await (await fetch('/app.js')).text()))).includes('Type the code')) throw new Error('the old version was gone already, so this shows nothing');
      await q.getByRole('button', { name: 'Confirm my email' }).click(); await q.getByText(`${name}@home.test is confirmed for ${name}.`).waitFor(); await q.close();
    });
    const q = await c.newPage(); q.setDefaultTimeout(9000); await q.goto('/'); await q.waitForTimeout(3000); await q.reload(); await kept(q); await q.close(); // now this version is kept
    upgrade('Newer');
    await job('a new version shows by itself in an app that was just opened', async () => {
      const r = await c.newPage(); r.setDefaultTimeout(9000); await r.goto('/'); await r.waitForFunction(() => document.documentElement.dataset.version === 'Newer'); await r.getByLabel('Username', { exact: true }).waitFor(); await r.close();
    });
    upgrade('Newest');
    await job('but not once someone has started to do something', async () => {
      const r = await c.newPage(); r.setDefaultTimeout(9000); await r.addInitScript(() => addEventListener('DOMContentLoaded', () => setTimeout(() => dispatchEvent(new Event('pointerdown')))));
      await r.goto('/'); await r.waitForFunction(async () => (await (await fetch('/')).text()).includes('"Newest"')); await r.waitForTimeout(700);
      if (await r.evaluate(() => document.documentElement.dataset.version) !== 'Newer') throw new Error('it was reloaded'); await r.close();
    });
  }
} finally { for (const b of browsers) await b.close(); mail.stop(); await s.stop(); }
finish('updates');
