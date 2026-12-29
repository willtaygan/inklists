// Merging, tested with the phone code the app really uses, against the real server code.
import { readFileSync } from 'node:fs';
import { startServer, person, call, check, finish, id, root, runPhp } from './lib.mjs';
import { Store, MemoryStorage } from '../public/static/core.js';

const server = await startServer();
try {
  const names = ['A', 'B', 'C'];
  const tokens = {};
  for (const n of names) tokens[n] = await person(server, n);
  let slowest = 0;
  const phone = (n, clock) => {
    const p = { drop: false };
    p.store = new Store(new MemoryStorage(), async body => {
      const t = Date.now(), r = await call(server, 'sync', body, tokens[n]);
      slowest = Math.max(slowest, Date.now() - t);
      if (!r.ok) throw new Error(`${r.status} ${r.error}`);
      if (p.drop) { p.drop = false; throw new Error('signal lost'); }
      return r;
    }, clock);
    return p;
  };

  const share = list => call(server, 'lists/share', { id: list, with: 'everyone' }, tokens.A); // new lists are private

  // --- The written cases. Steps happen in order, 40 ms apart. ---
  // The server's clock is real, so a phone's edits are aged by really waiting between steps. The trip to the server adds
  // to that age, so on a busy computer a case only counts if every trip was shorter than the wait; if not, wait longer.
  const { cases } = JSON.parse(readFileSync(`${root}/docs/merge-cases.json`, 'utf8'));
  const runCase = async (c, wait = 40) => {
    slowest = 0;
    const tick = () => new Promise(r => setTimeout(r, wait));
    const wrong = { A: 0, B: 0, C: 0 };
    const phones = Object.fromEntries(names.map(n => [n, phone(n, () => Date.now() + wrong[n])]));
    const L = id(), X = id();
    await phones.A.store.edit([{ type: 'list', target: L, create: true, set: { name: 'Groceries' } }, { type: 'item', target: X, create: true, list: L, set: { text: 'Milk' } }]);
    await phones.A.store.sync(); await share(L);
    for (const n of names) await phones[n].store.sync();
    const last = {};
    for (const s of c.steps) {
      await tick();
      if (s.clock) { wrong[s.clock] = s.seconds * 1000; continue; }
      if (s.sync) { phones[s.sync].drop = !!s.lose_reply; await phones[s.sync].store.sync().catch(e => { if (!s.lose_reply) throw e; }); continue; }
      const st = phones[s.phone].store;
      if (s.do) last[s.phone] = { op: (await st.edit([{ type: 'item', target: X, set: s.do }]))[0], back: Object.fromEntries(Object.keys(s.do).map(k => [k, !s.do[k]])) };
      else if (s.clear) last[s.phone] = { op: (await st.edit([{ type: 'item', target: X, set: { deleted: true }, only_if_done: true }]))[0], back: { deleted: false } };
      else if (s.undo) await st.edit([{ type: 'item', target: X, set: last[s.phone].back, undoes: last[s.phone].op.id }]);
    }
    for (let round = 0; round < 2; round++) for (const n of names) await phones[n].store.sync();
    if (slowest >= wait && wait < 2000) return runCase(c, Math.max(wait, slowest) * 2);
    for (const n of names) {
      const v = phones[n].store.view().items.get(X);
      const got = v.deleted ? null : v;
      check(`${c.name} (phone ${n})`, c.expect === null ? got === null : got && Object.entries(c.expect).every(([k, w]) => got[k] === w), got);
    }
  };
  // One at a time: the test server answers one request at a time, and a queue would age the edits.
  for (const c of cases) await runCase(c);

  // --- Random edits: three phones, random offline spells and lost replies. All must end the same. ---
  let seed = Number(process.env.SEED ?? Date.now() % 1e9);
  console.log('random seed', seed);
  const rnd = n => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 2147483648 * n); };
  for (let game = 0; game < 6; game++) {
    const phones = names.map(n => phone(n, (w => () => Date.now() + w)((rnd(3) - 1) * 3.6e6)));
    const L = id();
    await phones[0].store.edit([{ type: 'list', target: L, create: true, set: { name: `Game ${game}` } }]);
    await phones[0].store.sync(); await share(L);
    for (const p of phones) await p.store.sync();
    let added = 0;
    for (let step = 0; step < 70; step++) {
      const p = phones[rnd(3)];
      const mine = [...p.store.view().items.values()].filter(i => i.list === L);
      const it = mine[rnd(mine.length || 1)];
      const kind = rnd(10);
      if (kind < 2 || !it) { added++; await p.store.edit([{ type: 'item', target: id(), create: true, list: L, set: { text: `item ${step}` } }]); }
      else if (kind < 4) await p.store.edit([{ type: 'item', target: it.id, set: { done: !it.done } }]);
      else if (kind < 5) await p.store.edit([{ type: 'item', target: it.id, set: { text: `renamed ${step}` } }]);
      else if (kind < 6) await p.store.edit([{ type: 'item', target: it.id, set: { deleted: !it.deleted } }]);
      else if (kind < 7) { const d = mine.filter(i => i.done && !i.deleted); if (d.length) await p.store.edit(d.map(i => ({ type: 'item', target: i.id, set: { deleted: true }, only_if_done: true }))); }
      else { p.drop = rnd(4) === 0; await p.store.sync().catch(() => {}); p.drop = false; }
    }
    for (let round = 0; round < 2; round++) for (const p of phones) await p.store.sync();
    const show = p => JSON.stringify([...p.store.view().items.values()].filter(i => i.list === L).sort((a, b) => a.id < b.id ? -1 : 1));
    check(`game ${game}: all phones agree`, show(phones[0]) === show(phones[1]) && show(phones[1]) === show(phones[2]));
    check(`game ${game}: nothing lost, nothing doubled`, JSON.parse(show(phones[0])).length === added, { added });
    check(`game ${game}: nothing left waiting`, phones.every(p => p.store.waiting.length === 0));
    const fresh = phone('C', () => Date.now()); await fresh.store.sync();
    check(`game ${game}: a new phone sees the same`, show(fresh) === show(phones[0]));
  }

  // --- A slow send must not make a phone's own next edit look older. ---
  const A = tokens.A, now = () => Date.now();
  const L = id(), X = id();
  const op = (type, target, set, more = {}) => ({ id: id(), type, target, set, made_at: now(), base: 0, ...more });
  const send = (ops, t = A, more = {}) => call(server, 'sync', { cursor: 0, epoch: '', now: now(), ops, ...more }, t);
  await send([op('list', L, { name: 'Edge' }, { create: true }), op('item', X, { text: 'Eggs' }, { create: true, list: L })]);
  await share(L);
  await send([op('item', X, { done: true }, { made_at: now() + 60000 })]);
  const older = await send([op('item', X, { done: false }, { made_at: now() - 5000 })]);
  check("a phone's own edits apply in order", older.results[0].status === 'applied' && older.items.find(i => i.id === X).done === false);

  // --- Changing a value you had already seen counts, even if a slow connection made it look newer. ---
  const seenIt = async (base, epoch) => {
    const Y = id(), r = await send([op('item', Y, { text: 'Tea' }, { create: true, list: L })]);
    const late = await send([op('item', Y, { text: 'Green tea' }, { made_at: now() - 5000, base: base ?? r.cursor })], tokens.B, { epoch: epoch ?? r.epoch });
    return late.results[0].status;
  };
  check('a change to a value you had seen counts', await seenIt() === 'applied');
  check('…but not if you had not seen it', await seenIt(0) === 'newer_kept');
  check('…nor if what you saw was before a restore', await seenIt(undefined, 'another') === 'newer_kept');

  // --- Bad changes are refused one at a time. ---
  const good = id();
  const mixed = await send([op('item', X, { text: '' }), op('item', X, { colour: 'red' }), op('item', X, { done: 'yes' }), op('person', X, { name: 'x' }),
    op('item', X, { text: 'x'.repeat(501) }), 'nonsense', op('item', id(), { done: true }), op('item', id(), { text: 'orphan' }, { create: true, list: id() }),
    op('item', good, { text: '  Bread\n and \u0000 butter 🧈 ' }, { create: true, list: L })]);
  check('bad changes are refused and the good one behind them applies',
    mixed.results.map(r => r.status).join() === 'rejected,rejected,rejected,rejected,rejected,rejected,gone,gone,applied', mixed.results);
  check('text is tidied', mixed.items.find(i => i.id === good)?.text === 'Bread and butter 🧈');
  const twice = op('item', id(), { text: 'Once' }, { create: true, list: L });
  await Promise.all([1, 2, 3, 4].map(() => send([twice])));
  check('the same new item sent four times appears once', (await send([])).items.filter(i => i.text === 'Once').length === 1);
  check('more than 200 changes at once is refused', (await send(Array(201).fill(twice))).status === 422);
  check('a missing phone clock is refused', (await send([twice], A, { now: null })).status === 422);

  // --- Half an emoji (a cut-off paste) must not block the edits behind it. ---
  const half = phone('A', now), H = id();
  await half.store.edit([{ type: 'item', target: H, create: true, list: L, set: { text: 'Cake \ud83c' } }, { type: 'item', target: id(), create: true, list: L, set: { text: 'After the cake 🎂' } }]);
  const sent = await half.store.sync().then(() => true, e => String(e));
  const texts = [...half.store.items.values()].map(i => i.text);
  check('half an emoji does not stop the phone from sending', sent === true && texts.includes('Cake \ufffd') && texts.includes('After the cake 🎂'), sent);

  // --- A restore while a phone holds more edits than one request takes. ---
  const sql = q => runPhp(`InkLists\\Db::open(getenv('DB'))->exec(getenv('SQL'));`, { DB: server.db, SQL: q });
  const [holder, other] = [phone('A', now), phone('B', now)], Z = id();
  await holder.store.edit([{ type: 'item', target: Z, create: true, list: L, set: { text: 'Flour' } }]);
  sql('UPDATE counter SET rev = rev + 1000'); // a busy week, made after the copy…
  await holder.store.sync(); await other.store.sync();
  await holder.store.edit(Array.from({ length: 200 }, (_, i) => ({ type: 'item', target: id(), create: true, list: L, set: { text: `Bulk ${i}` } })));
  await holder.store.edit([{ type: 'item', target: Z, set: { text: 'Older name' } }]);
  sql("UPDATE counter SET rev = rev - 1000, epoch = 'restored'"); // …that the copy does not have
  await new Promise(r => setTimeout(r, 1500));
  await other.store.sync(); await other.store.edit([{ type: 'item', target: Z, set: { text: 'Newer name' } }]); await other.store.sync();
  const shownAt = []; holder.store.onchange = () => shownAt.push(holder.store.waiting.length);
  await holder.store.sync();
  check('after a restore, the 201st waiting edit does not overwrite a newer one', holder.store.items.get(Z).text === 'Newer name', holder.store.items.get(Z));
  check('the screen is told after every request, not only at the end', shownAt.includes(1) && shownAt.at(-1) === 0, shownAt);
  // An edit made in a tab that has not yet heard of the restore.
  const shared = new MemoryStorage(), sender = body => call(server, 'sync', body, A);
  const [tab1, tab2] = [new Store(shared, sender, now), new Store(shared, sender, now)];
  await tab1.sync(); await tab2.load(); sql("UPDATE counter SET epoch = 'restored again'"); await tab1.sync();
  await tab2.edit([{ type: 'item', target: Z, set: { done: true } }]);
  await tab2.load();
  check('nor does one made in a tab that had not heard of the restore', tab2.waiting[0].op.base === 0, tab2.waiting);

  // --- What the server cannot keep is handed back, not dropped. ---
  const P = id(), balloons = id(), cake = id(), keeper = phone('A', now);
  await keeper.store.edit([{ type: 'list', target: P, create: true, set: { name: 'Party' } }]);
  await keeper.store.edit([{ type: 'item', target: cake, create: true, list: P, set: { text: 'Cake' } }]);
  await keeper.store.sync();
  await keeper.store.edit([{ type: 'item', target: balloons, create: true, list: P, set: { text: 'Baloons' } }]);
  await keeper.store.edit([{ type: 'item', target: balloons, set: { text: 'Balloons' } }]);
  await keeper.store.edit([{ type: 'item', target: cake, set: { done: true } }]);
  const oops = id();
  await keeper.store.edit([{ type: 'item', target: oops, create: true, list: P, set: { text: 'Oops' } }]);
  await keeper.store.edit([{ type: 'item', target: oops, set: { deleted: true } }]);
  await keeper.store.edit([{ type: 'item', target: Z, set: { text: 'x'.repeat(501) } }]);
  sql(`DELETE FROM items WHERE list_id = '${P}'; DELETE FROM list_people WHERE list_id = '${P}'; DELETE FROM lists WHERE id = '${P}'; UPDATE counter SET epoch = 'restored once more'`);
  keeper.drop = true; await keeper.store.sync().catch(() => {}); // the first reply is lost
  await keeper.store.sync();
  const lost = () => keeper.store.lost().map(e => [e.about.list, e.set.text ?? e.about.text.slice(0, 20), e.set.done]);
  const want = JSON.stringify([['Party', 'Balloons', null], ['Party', 'Cake', true], ['Edge', 'x'.repeat(501), null]]);
  check('edits the server answers gone or rejected are handed back, one line for each item', JSON.stringify(lost()) === want, lost());
  await keeper.store.load(); await keeper.store.sync();
  check('and are still there after closing the app', JSON.stringify(lost()) === want, lost());
  // One edit that makes a list and an item in it keeps the list's name too. A refused removal is told; one of something gone is not.
  const [q, inQ] = [id(), id()];
  keeper.store.send = async body => { const r = await call(server, 'sync', { ...body, ops: [] }, A); r.results = body.ops.map(o => ({ id: o.id, status: o.target === Z ? 'rejected' : 'gone' })); return r; };
  await keeper.store.forgetLost();
  await keeper.store.edit([{ type: 'list', target: q, create: true, set: { name: 'Trip' } }, { type: 'item', target: inQ, create: true, list: q, set: { text: 'Map' } }, { type: 'item', target: X, set: { deleted: true } }, { type: 'item', target: Z, set: { deleted: true } }]);
  await keeper.store.sync();
  check('a refused item names the list made with it', keeper.store.lost().find(e => e.set.text === 'Map')?.about.list === 'Trip', keeper.store.lost());
  check('a refused removal is told, a removal of something gone is not', keeper.store.lost().filter(e => e.set.deleted).length === 1, keeper.store.lost());
  await keeper.store.forgetLost(); await keeper.store.load();
  check('until the person has seen them', keeper.store.lost().length === 0 && keeper.store.waiting.length === 0);

  // --- Removed for good after 30 days: a phone that was away still loses the item. ---
  const away = phone('A', now), busy = phone('A', now), gone = id();
  await busy.store.edit([{ type: 'item', target: gone, create: true, list: L, set: { text: 'Old' } }]);
  await busy.store.sync(); await away.store.sync();
  await busy.store.edit([{ type: 'item', target: gone, set: { deleted: true } }]); await busy.store.sync();
  const purge = days => JSON.parse(runPhp(`echo json_encode((new InkLists\\Sync(InkLists\\Db::open(getenv('DB')), fn() => InkLists\\Db::nowMs() + ${days} * 86400000))->purge());`, { DB: server.db }));
  check('removed items are kept for 30 days', purge(29).items === 0);
  check('and then dropped', purge(31).items >= 1);
  // A removal made long ago on a phone that was offline: everyone still gets 30 days to bring it back.
  const lateId = id(), day = 86400000;
  await send([op('item', lateId, { text: 'Late' }, { create: true, list: L, made_at: now() - 40 * day })]);
  const late = await send([op('item', lateId, { deleted: true }, { made_at: now() - 31 * day })]);
  check('a removal that arrives late is dated when it arrived', now() - late.items.find(i => i.id === lateId).deleted_at < 60000);
  purge(0);
  check('and is not dropped the same night', (await send([])).items.some(i => i.id === lateId));
  purge(31);
  check('but is after 30 days', !(await send([])).items.some(i => i.id === lateId));
  await away.store.edit([{ type: 'item', target: gone, set: { text: 'Still here?' } }]);
  await away.store.sync();
  check('a phone that was away drops it too, and is not stuck', !away.store.view().items.has(gone) && away.store.waiting.length === 0);

  check('the server logged no errors', !/inklists:|Fatal|Warning|Deprecated/.test(server.log()), server.log().match(/.*(inklists:|Fatal|Warning|Deprecated).*/g));
} finally { await server.stop(); }
finish('sync');
