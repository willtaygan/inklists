// The laptop's daily copy: accepts a good copy, refuses every kind of bad one.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync, readdirSync, copyFileSync } from 'node:fs';
import { startServer, admin, check, finish, root } from './lib.mjs';
const s = await startServer(); await s.stop();
const run = (from, to) => { try { return [0, execFileSync('python', [`${root}/tools/collect_copy.py`, 'nobody@localhost', to, '--quiet', '--from-folder', from], { encoding: 'utf8', stdio: 'pipe' })]; } catch (e) { return [e.status, e.stderr]; } };
const priv = `${s.dir}/p`, good = `${s.dir}/good`, drive = `${s.dir}/drive`; for (const d of [priv, good, drive]) mkdirSync(d);
admin(s.db, 'add-person', 'Alex'); admin(s.db, 'nightly', priv, good);
for (let i = 1; i <= 35; i++) writeFileSync(`${drive}/inklists-2025-${String(Math.ceil(i / 28)).padStart(2, '0')}-${String((i - 1) % 28 + 1).padStart(2, '0')}-1120.sqlite`, 'old');
writeFileSync(`${drive}/family photo.jpg`, 'not ours');
const [code, said] = run(good, drive); check('a good copy is saved', code === 0, said);
const kept = readdirSync(drive); check('30 are kept, and other files are left alone', kept.filter(f => f.endsWith('.sqlite')).length === 30 && kept.includes('family photo.jpg'), kept.length);
check('running twice is fine', run(good, drive)[0] === 0);
const windowless = `import sys, runpy; sys.stdout = None; sys.argv[0] = 'collect_copy.py'; runpy.run_path(r'${root}/tools/collect_copy.py', run_name='__main__')`;
let silent = 0; try { execFileSync('python', ['-c', windowless, 'nobody@localhost', drive, '--quiet', '--from-folder', good], { stdio: 'pipe' }); } catch (e) { silent = String(e.stderr); }
check('so is running it without a window, as pythonw does', silent === 0, silent);
const bad = (name, want, change) => {
  const d = `${s.dir}/${name}`; mkdirSync(d); for (const f of readdirSync(good)) copyFileSync(`${good}/${f}`, `${d}/${f}`);
  change(d); const out = `${s.dir}/out-${name}`; mkdirSync(out); const [c, m] = run(d, out);
  check(`refused: ${name}`, c === 1 && m.includes(want) && readdirSync(out).length === 0, [c, m]);
};
const info = d => JSON.parse(readFileSync(`${d}/inklists-offsite.json`)), put = (d, j) => writeFileSync(`${d}/inklists-offsite.json`, JSON.stringify(j));
const later = `${s.dir}/later`, two = `${s.dir}/two`; for (const d of [later, two]) mkdirSync(d);
for (const f of readdirSync(good)) copyFileSync(`${good}/${f}`, `${later}/${f}`);
put(later, { ...info(good), created_at: new Date(Date.parse(info(good).created_at) - 7200e3).toISOString().slice(0, 19) + 'Z' });
run(good, two); run(later, two); check('a second copy the same day does not hide the first', readdirSync(two).length === 2, readdirSync(two));
bad('altered', 'does not match', d => writeFileSync(`${d}/inklists-offsite.sqlite`, 'x'));
bad('old', 'has not made a new copy', d => put(d, { ...info(d), created_at: '2026-01-01T00:00:00Z' }));
bad('miscounted', 'missing items', d => put(d, { ...info(d), counts: { items: 5 } }));
check('refused: the folder is missing', run(good, `${s.dir}/nowhere`)[1].includes('is not there'));
finish('copy');
