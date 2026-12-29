// Starts a private copy of the server on this computer, with its own empty database.
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:net';
import { randomUUID } from 'node:crypto';

export const root = dirname(dirname(fileURLToPath(import.meta.url)));
const winPhp = join(process.env.LOCALAPPDATA ?? '', 'php8.3');
const [php, phpArgs] = existsSync(join(winPhp, 'php.exe'))
  ? [join(winPhp, 'php.exe'), ['-d', `extension_dir=${join(winPhp, 'ext')}`, ...['pdo_sqlite', 'sqlite3', 'mbstring'].flatMap(e => ['-d', `extension=${e}`])]]
  : ['php', []];

export const admin = (db, ...args) =>
  execFileSync(php, [...phpArgs, join(root, 'bin/admin.php'), ...args], { env: { ...process.env, INKLISTS_DB: db }, encoding: 'utf8', stdio: 'pipe' }).trim();
export const runPhp = (code, env = {}) =>
  execFileSync(php, [...phpArgs, '-r', `require '${root.replaceAll('\\', '/')}/src/bootstrap.php'; ${code}`], { env: { ...process.env, ...env }, encoding: 'utf8', stdio: 'pipe' }).trim();

const freePort = () => new Promise(res => { const s = createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); }); });

export async function startServer() {
  const dir = mkdtempSync(join(tmpdir(), 'inklists-'));
  const db = join(dir, 'lists.sqlite');
  admin(db, 'migrate');
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  let log = '', child;
  const start = async () => {
    child = spawn(php, [...phpArgs, '-S', `127.0.0.1:${port}`, '-t', join(root, 'public'), join(root, 'public/index.php')],
      { env: { ...process.env, INKLISTS_DB: db }, stdio: ['ignore', 'ignore', 'pipe'] });
    child.stderr.on('data', d => { log += d; });
    for (let i = 0; ; i++) {
      try { await fetch(url); return; } catch { if (i > 100) throw new Error('server did not start: ' + log); await new Promise(r => setTimeout(r, 50)); }
    }
  };
  const stop = () => new Promise(r => { if (child.exitCode !== null || child.signalCode) return r(); child.once('exit', r); child.kill(); });
  await start();
  return { url, db, dir, port, log: () => log, start, stop };
}

export async function call(server, path, body = {}, token, headers = {}) {
  const r = await fetch(`${server.url}/api/v1/${path}`, { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers } });
  return { status: r.status, headers: r.headers, ...(await r.json()) };
}

export const inviteOf = line => line.split('#invite=')[1];
export async function person(server, name, isAdmin = false) {
  const invite = inviteOf(admin(server.db, 'add-person', name, ...(isAdmin ? ['--admin'] : [])));
  return (await call(server, 'invite/accept', { invite, password: `${name}-password`, kind: 'app', device: `${name} phone` })).token;
}
/** New lists are private. This waits for one to arrive and shares it, for tests that are not about who sees what. */
export async function shareNew(s, name) {
  for (let i = 0; i < 100; i++) {
    if (Number(runPhp(`$p = InkLists\\Db::open(getenv('DB')); $n = 0; foreach (InkLists\\Db::all($p, "SELECT id, created_by FROM lists WHERE name = ? AND audience <> 'everyone'", [getenv('NAME')]) as $l) {
      (new InkLists\\Sharing($p))->change(['id' => $l['created_by'], 'is_admin' => false], $l['id'], 'everyone'); $n++; } echo $n;`, { DB: s.db, NAME: name }))) return;
    await new Promise(r => setTimeout(r, 50));
  }
  throw new Error('there is no list to share');
}
export const id = () => randomUUID();

/** Tap like a person, who first sees what is there: wait until the page has been still for a moment. The app ignores a tap where
 *  something else was a moment ago, and a robot is fast enough to run into that. doubletap.mjs tests that rule and does without this. */
export function unhurried(browser) {
  const newContext = browser.newContext.bind(browser);
  browser.newContext = async options => {
    const ctx = await newContext(options), newPage = ctx.newPage.bind(ctx);
    await ctx.addInitScript(() => { window.changedAt = -1000; new MutationObserver(() => { window.changedAt = performance.now(); }).observe(document, { subtree: true, childList: true, attributeFilter: ['hidden'] }); });
    ctx.newPage = async () => {
      const page = await newPage(), proto = Object.getPrototypeOf(page.locator('body'));
      if (!proto.unhurried) for (const how of ['click', 'tap']) {
        const real = proto[how]; proto.unhurried = true;
        proto[how] = async function (...a) {
          await this.waitFor().catch(() => {}); // the tap itself says what is wrong
          await this.page().waitForFunction(() => !(performance.now() - window.changedAt < 320), null, { timeout: 3000 }).catch(() => {});
          return real.apply(this, a);
        };
      }
      return page;
    };
    return ctx;
  };
  return browser;
}

let pass = 0; const failed = [];
export function check(name, ok, detail) {
  if (ok) { pass++; } else { failed.push(name); console.log(`FAIL  ${name}`, detail === undefined ? '' : JSON.stringify(detail)); }
}
export function finish(label) {
  console.log(`${label}: ${pass} passed, ${failed.length} failed`);
  process.exitCode = failed.length || !pass ? 1 : 0;
}
