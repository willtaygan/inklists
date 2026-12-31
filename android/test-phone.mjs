// Drives the real app on an emulator, step by step (see JourneyTest.kt), against the private server test.mjs started.
// It clears the InkLists app on that emulator, so it refuses to run on a real phone.
import { execFile } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { call, id } from '../tests/lib.mjs';

const APP = 'io.github.willtaygan.inklists';
const CODE = 'org.inklists.app'; // where the tests are in the code
export async function phone({ server, tokens, invite, run, gradle, here, device }) {
  const sdk = process.env.ANDROID_HOME;
  if (!sdk) { console.log('Set ANDROID_HOME to the Android SDK folder.'); return 1; }
  let serial = device; // of the one emulator every command below goes to
  const out = (...a) => promisify(execFile)(join(sdk, 'platform-tools', process.platform === 'win32' ? 'adb.exe' : 'adb'), [...(serial ? ['-s', serial] : []), ...a], { encoding: 'buffer', maxBuffer: 1e8 }).then(r => r.stdout);
  const adb = async (...a) => (await out(...a)).toString();
  const wait = ms => new Promise(r => setTimeout(r, ms));
  // If it closes half way, adb must not turn to a real phone that happens to be plugged in.
  try { serial = (await adb('get-serialno')).trim(); } catch (e) { console.log(`Which emulator? Add its name, such as emulator-5554. ${e.stderr ?? e.message}`); return 1; }
  if ((await adb('shell', 'getprop', 'ro.kernel.qemu')).trim() !== '1') { console.log('This is a real phone. These tests only run on an emulator.'); return 1; }
  if (await run(gradle, [':app:assembleDebug', ':app:assembleDebugAndroidTest', '--console=plain', '-q'])) return 1;

  const signal = async on => {
    for (const s of ['wifi', 'data']) await adb('shell', 'svc', s, on ? 'enable' : 'disable');
    for (let i = 0; ; i++) {
      const up = await adb('shell', 'ping -c1 -W1 10.0.2.2').then(() => true, () => false);
      if (up === on) return;
      if (i > 60) throw new Error(`the emulator's signal did not go ${on ? 'on' : 'off'}`);
      await wait(500);
    }
  };
  // The phone reaches the server through here. When `slow`: sharing with everyone takes 9 seconds to get there, and after sharing with
  // chosen people the server is busy for the next sync, or, the second time, has signed the phone out.
  let slow = false, next = null, chosen = 0;
  const road = createServer(async (q, a) => {
    let body = ''; for await (const part of q) body += part;
    if (slow && q.url.endsWith('/lists/share') && body.includes('"everyone"')) await wait(9000);
    if (next && q.url.endsWith('/sync')) { const [status, error] = next; next = null; a.writeHead(status, { 'Content-Type': 'application/json' }); return a.end(JSON.stringify({ ok: false, error, message: error })); }
    try {
      const { host, connection, 'content-length': _, 'accept-encoding': __, ...headers } = q.headers;
      const r = await fetch(server.url + q.url, { method: q.method, headers, ...(body ? { body } : {}) }), text = await r.text();
      if (slow && q.url.endsWith('/lists/share') && body.includes('[')) next = ++chosen === 1 ? [503, 'busy'] : [401, 'signed_out'];
      a.writeHead(r.status, { 'Content-Type': r.headers.get('content-type') ?? 'text/plain' }); a.end(text);
    } catch { a.destroy(); }
  });
  await new Promise(up => road.listen(0, '127.0.0.1', up));
  const failed = [];
  const ok = (what, good) => { console.log(`${good ? 'ok   ' : 'FAIL '} ${what}`); if (!good) failed.push(what); return good; };
  const instrument = async (what, tests) => {
    await adb('shell', 'am', 'force-stop', APP); // every step starts the app afresh
    const r = await adb('shell', 'am', 'instrument', '-w', '-e', 'class', `${CODE}.${what}`, '-e', 'server', `http://10.0.2.2:${road.address().port}`, '-e', 'invite', invite, `${APP}.test/androidx.test.runner.AndroidJUnitRunner`);
    if (!ok(what, r.includes(`OK (${tests} test`))) { console.log(r.slice(0, 3000)); throw new Error('stopped at the first failed step'); }
  };
  const step = name => instrument(`JourneyTest#${name}`, 1);

  // The other people, and what the server holds.
  const send = async ops => { const r = await call(server, 'sync', { epoch: '', cursor: 0, now: Date.now(), ops: ops.map(o => ({ id: id(), type: 'item', made_at: Date.now(), base: 0, ...o })) }, tokens.B); if (!r.ok) throw new Error(r.error); return r; };
  const items = async () => { const r = await send([]); const g = r.lists.find(l => l.name === 'Groceries').id; return r.items.filter(i => i.list === g); };
  const has = async (text, want) => { const i = (await items()).filter(x => x.text === text); return i.length === 1 && Object.entries(want).every(([k, v]) => i[0][k] === v); };
  const add = async (list, ...texts) => { let n = Date.now() - 1000; await send(texts.map(text => ({ target: id(), create: true, list, set: { text }, made_at: n++ }))); };

  // The step runs offline until it says it is ready; then the signal comes back.
  const whileTheSignalReturns = async (name) => {
    await adb('shell', 'run-as', APP, 'rm', '-f', 'files/ready');
    const back = async () => { for (let i = 0; i < 80; i++) { if (await adb('shell', 'run-as', APP, 'ls', 'files/ready').then(s => /ready$/m.test(s) && !/No such/.test(s), () => false)) return signal(true); await wait(300); } };
    await Promise.all([step(name), back()]);
  };

  await Promise.all([adb('install', '-r', '-t', join(here, 'app/build/outputs/apk/debug/app-debug.apk')), adb('install', '-r', '-t', join(here, 'app/build/outputs/apk/androidTest/debug/app-debug-androidTest.apk'))]);
  await adb('shell', 'pm', 'clear', APP);
  await signal(true);
  try {
    await instrument('StorageTest', 13);
    await step('step1_signInAddTickUndoClear');
    ok('server: Milk was cleared, Bread is ticked, the undone add is gone', await has('Milk', { done: true, deleted: true }) && await has('Bread', { done: true, deleted: false }) && await has('Mistake', { deleted: true }) && await has('Eggs', { done: false, deleted: false }));
    const list = (await items())[0].list;
    await add(list, 'Oat bran');
    const more = ['Hardware store', 'Camping', 'Library books'].map(name => ({ type: 'list', target: id(), create: true, set: { name } }));
    await send(more); const share = (n, w) => call(server, 'lists/share', { id: more[n].target, with: w }, tokens.B); for (const n of [0, 1, 2]) await share(n, 'everyone');
    await add(more[1].target, ...Array.from({ length: 24 }, (_, n) => n === 2 ? 'A long one: tent pegs, the spare guy ropes and the big mallet from the shed' : `Item ${n + 1}`));
    await step('step2_newLabels');
    ok('server: Milk was restored', await has('Milk', { deleted: false }));
    await step('step2a_sharing');
    slow = true; await step('step2c_slowSharing'); slow = false;
    await step('step2d_inviteSomeone');
    const people = (await call(server, 'people', {}, tokens.A)).people.filter(p => !p.joined).map(p => p.name);
    ok('server: Gus and Hal are invited, and nobody else is', ['Gus', 'Hal'].every(n => people.includes(n)) && !people.includes('Ida'));
    const whoIs = async n => (await call(server, 'sync', {}, tokens[n])).me.id;
    await share(2, [await whoIs('A')]); await call(server, 'lists/share', { id: more[2].target, others_add: true }, tokens.B);
    await step('step2e_othersAddPeople');
    ok('server: C was added to the list of B', (await call(server, 'sync', {}, tokens.C)).list_ids.includes(more[2].target)); await share(2, 'everyone');
    await step('step2b_jobs');
    await signal(false);
    await step('step3_offlineEdits');
    await step('step4_stillThereAfterARestart');
    ok('server: has not heard of the offline edits', !await has('Batteries', {}) && await has('Eggs', { done: false }));
    await add(list, 'Coffee');
    await whileTheSignalReturns('step5_sentWhenTheSignalReturns');
    ok('server: the offline edits arrived once', await has('Batteries', { deleted: false }) && await has('Eggs', { done: true }));
    await signal(false);
    await add(list, 'Tea');
    await whileTheSignalReturns('step5b_freshWhenTheSignalReturns');
    await signal(false);
    await step('step6_offlineOnceMore');
    const devices = (await call(server, 'devices', {}, tokens.A)).devices.filter(d => d.person === 'A' && !d.this_device);
    for (const d of devices) await call(server, 'devices/sign-out', { id: d.id }, tokens.A);
    await signal(true);
    await step('step7_signedOutByTheServer');
    ok('server: the edit made before being signed out arrived', await has('Candles', { deleted: false }));
    await step('step7b_slowSaves');
    ok('server: what was saved slowly arrived once', await has('Slow one', { deleted: false }) && await has('Only once', { deleted: false }) && await has('And leave', { deleted: false }));
    await step('step7c_notSaved');
    await step('step7d_stillNotSavedAfterARestart');
    await signal(false);
    await step('step7e_offlineInTwoLists');
    await share(0, 'me');
    await whileTheSignalReturns('step7f_listTakenAway');
    ok('server: the edit to the other list arrived', await has('Kept one', { deleted: false }) && !(await send([])).items.some(i => i.text === 'Hinges'));
    await step('step8_longListAndSettings');
    ok('server: the phone has no sign-in left', (await call(server, 'devices', {}, tokens.A)).devices.filter(d => d.person === 'A').length === 1);
    await step('step9_invite');
    await signal(false);
    await step('step10_signOutWithoutTheServer');
    await signal(true);
    await step('step11_signInDamaged');
  } catch (e) { ok(e.message, false); } finally {
    await signal(true).catch(() => {}); road.close(); road.closeAllConnections();
    const shots = join(here, 'build', 'screens'); mkdirSync(shots, { recursive: true });
    const names = (await adb('shell', 'run-as', APP, 'ls', 'files').catch(() => '')).match(/[\w-]+\.png/g) ?? [];
    await Promise.all(names.map(async n => writeFileSync(join(shots, n), await out('exec-out', 'run-as', APP, 'cat', `files/${n}`))));
    console.log(`${names.length} screenshots in android/build/screens`);
  }
  console.log(failed.length ? `phone: ${failed.length} FAILED` : 'phone: all passed');
  return failed.length ? 1 : 0;
}
