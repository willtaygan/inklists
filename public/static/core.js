// The phone's half of syncing: what the server last said, plus this phone's edits still waiting to go.
// No screen code, so the tests drive exactly what the phones run.

export const newId = () => crypto.randomUUID?.() ?? [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join('');

/** Text the way the server will store it, so that what shows is what is kept, and nothing invisible counts as text. */
export const tidy = s => s.replace(/[\p{Cc}\s\u180e]+/gu, ' ').trim();

/** Half an emoji, left by a cut-off paste, makes the server refuse the whole request: send a stand-in for it. */
const whole = ({ about, ...op }) => ({ ...op, set: Object.fromEntries(Object.entries(op.set).map(([k, v]) => [k, typeof v === 'string' ? v.replace(/\p{Cs}/gu, '\ufffd') : v])) });

/** Apply one waiting edit to a copy of the rows, the way the server will if nobody else changed them. */
function overlay(rows, op) {
  const map = rows[op.type];
  const row = map.get(op.target);
  if (op.create) {
    if (!row) map.set(op.target, { id: op.target, created_at: op.made_at, ...(op.type === 'item' ? { list: op.list, done: false, deleted: false } : { archived: false, shared: 'me' }), ...op.set });
    return;
  }
  if (!row || (op.only_if_done && !row.done)) return;
  const next = { ...row, ...op.set };
  if ('done' in op.set) next.done_at = op.made_at;
  if ('deleted' in op.set) next.deleted_at = op.made_at;
  map.set(op.target, next);
}

export class Store {
  /** @param storage see IdbStorage below; @param send (body) => reply; @param clock the phone's clock */
  constructor(storage, send, clock = () => Date.now()) {
    // onchange(ids) runs whenever the rows here change, so that a tap never acts on something the screen does not show yet.
    // ids: the items other people changed.
    Object.assign(this, { onchange: () => {}, refused: [], storage, send, clock, meta: { cursor: 0, epoch: '', me: null }, lists: new Map(), items: new Map(), waiting: [] });
  }

  async load(news = []) {
    const s = await this.storage.read();
    this.meta = { cursor: 0, epoch: '', me: null, ...s.meta };
    this.lists = new Map(s.lists.map(l => [l.id, l]));
    this.items = new Map(s.items.map(i => [i.id, i]));
    this.waiting = s.waiting; // [{ key, op }] in the order they were made
    this.refused = s.refused; // edits the server could not keep, until the person has seen them
    this.onchange(news);
  }

  /** What to show: the server's rows with this phone's waiting edits on top. */
  view() {
    const rows = { list: new Map(this.lists), item: new Map(this.items) };
    for (const { op } of this.waiting) overlay(rows, op);
    return { lists: rows.list, items: rows.item };
  }

  /** Save an edit on the phone. It is safe once this resolves, with or without a signal. */
  async edit(changes) {
    const v = this.view();
    // about: the names as they are now, in case the server cannot keep the edit. They are not sent.
    const about = c => { const row = v[`${c.type}s`].get(c.target); return { text: row?.text ?? row?.name, list: v.lists.get(row?.list ?? c.list)?.name ?? changes.find(x => x.type === 'list' && x.target === c.list)?.set.name }; };
    const ops = changes.map(c => ({ id: newId(), made_at: this.clock(), base: this.meta.cursor, about: about(c), ...c }));
    const rows = await this.storage.add(ops, this.meta.epoch);
    this.waiting.push(...rows.filter(r => !this.waiting.some(w => w.key === r.key)));
    return ops;
  }

  /** What the server could not keep, one entry for each item or list: { type, set, about }. Removing what is gone lost nothing. */
  lost() {
    const all = new Map();
    for (const { type, target, set, about, status } of this.refused) {
      const e = all.get(target) ?? { type, set: {}, about: {} };
      Object.assign(e.set, set);
      e.told ||= status === 'rejected';
      for (const k of ['text', 'list']) e.about[k] ??= about?.[k];
      all.set(target, e);
    }
    return [...all.values()].filter(e => e.told || !e.set.deleted);
  }

  /** The person has seen them. */
  async forgetLost() {
    await this.storage.forget(this.refused.map(op => op.id));
    await this.load();
  }

  /** Send what is waiting and collect what is new. */
  async sync() {
    for (;;) {
      await this.load(); // another tab may have sent or added something
      if (this.meta.signed_out) return; // … or signed out
      const batch = this.waiting.slice(0, 200);
      const reply = await this.send({ epoch: this.meta.epoch, cursor: this.meta.cursor, now: this.clock(), ops: batch.map(w => whole(w.op)) });
      const me = reply.me ?? this.meta.me;
      const refused = batch.map(({ op }, i) => ({ ...op, status: reply.results[i]?.status })).filter(op => ['gone', 'rejected'].includes(op.status));
      // Lists that are no longer shared with this person leave the phone, items and all.
      const mine = new Set(reply.list_ids ?? this.lists.keys()), dropLists = [...this.lists.keys()].filter(id => !mine.has(id));
      const dropItems = dropLists.length ? [...this.items.values()].filter(i => !mine.has(i.list)).map(i => i.id) : [];
      // Sharing a list sends all its items again: only those that look different are news.
      const news = reply.reset ? [] : reply.items.filter(i => {
        const was = this.items.get(i.id);
        return i.changed_by !== me?.id && !(was && ['text', 'done', 'deleted'].every(k => was[k] === i[k]));
      }).map(i => i.id);
      await this.storage.commit({ reset: reply.reset, dropLists, dropItems, lists: reply.lists, items: reply.items, sent: batch.map(w => w.key), refused,
        meta: { ...this.meta, cursor: reply.cursor, epoch: reply.epoch, me } });
      await this.load(news);
      if (batch.length < 200) return;
    }
  }
}

/** Revisions from before a restore mean nothing after it: an edit that was based on one is judged by time alone. */
const noBase = op => ({ ...op, base: 0 });

/** Same behaviour as IdbStorage, in memory: for tests. */
export class MemoryStorage {
  constructor() { this.s = { meta: {}, lists: new Map(), items: new Map(), waiting: [], refused: [] }; this.key = 0; }
  async read() { return structuredClone({ meta: this.s.meta, lists: [...this.s.lists.values()], items: [...this.s.items.values()], waiting: this.s.waiting, refused: this.s.refused }); }
  async add(ops, epoch) { const rows = ops.map(op => ({ key: ++this.key, op: epoch === (this.s.meta.epoch ?? '') ? op : noBase(op) })); this.s.waiting.push(...structuredClone(rows)); return rows; }
  async forget(ids) { this.s.refused = this.s.refused.filter(op => !ids.includes(op.id)); }
  async commit({ reset, dropLists = [], dropItems = [], lists, items, sent, refused, meta }) {
    if (reset) { this.s.lists.clear(); this.s.items.clear(); }
    for (const id of dropLists) this.s.lists.delete(id);
    for (const id of dropItems) this.s.items.delete(id);
    for (const l of lists) this.s.lists.set(l.id, l);
    for (const i of items) this.s.items.set(i.id, i);
    this.s.waiting = this.s.waiting.filter(w => !sent.includes(w.key));
    if (meta.epoch !== this.s.meta.epoch) this.s.waiting = this.s.waiting.map(w => ({ ...w, op: noBase(w.op) }));
    this.s.refused.push(...refused);
    this.s.meta = meta;
  }
}

/** The phone's own database. Each method is one transaction: it happens completely or not at all. */
export class IdbStorage {
  constructor(name = 'inklists') { this.name = name; }
  db() {
    return this.open ??= new Promise((resolve, reject) => {
      const r = indexedDB.open(this.name, 1);
      r.onupgradeneeded = () => {
        for (const s of ['lists', 'items']) r.result.createObjectStore(s, { keyPath: 'id' });
        r.result.createObjectStore('waiting', { autoIncrement: true });
        r.result.createObjectStore('meta');
      };
      r.onsuccess = () => { r.result.onclose = () => { this.open = null; }; resolve(r.result); };
      r.onerror = () => { this.open = null; reject(r.error); };
    });
  }
  async tx(mode, work) {
    const start = db => db.transaction(['lists', 'items', 'waiting', 'meta'], mode);
    const opening = this.db(), db = await opening;
    let t;
    try { t = start(db); } catch { // the phone dropped the connection while the app was in the background
      if (this.open === opening) this.open = null;
      t = start(await this.db());
    }
    return new Promise((resolve, reject) => {
      const out = work(n => t.objectStore(n));
      t.oncomplete = () => resolve(out());
      t.onabort = t.onerror = () => reject(t.error ?? new Error('storage failed'));
    });
  }
  read() {
    return this.tx('readonly', s => {
      const lists = s('lists').getAll(), items = s('items').getAll(), ops = s('waiting').getAll(), keys = s('waiting').getAllKeys(), meta = s('meta').get('meta'), refused = s('meta').get('refused');
      return () => ({ meta: meta.result ?? {}, lists: lists.result, items: items.result, waiting: ops.result.map((op, i) => ({ key: keys.result[i], op })), refused: refused.result ?? [] });
    });
  }
  /** @param epoch the one the edits' bases belong to; another tab may have heard of a restore since */
  add(ops, epoch) {
    return this.tx('readwrite', s => {
      const rows = [], meta = s('meta').get('meta');
      meta.onsuccess = () => { for (const o of ops) { const op = epoch === (meta.result?.epoch ?? '') ? o : noBase(o); s('waiting').add(op).onsuccess = e => rows.push({ key: e.target.result, op }); } };
      return () => rows;
    });
  }
  /** The person has seen these refused edits. */
  forget(ids) {
    return this.tx('readwrite', s => {
      const old = s('meta').get('refused');
      old.onsuccess = () => s('meta').put((old.result ?? []).filter(op => !ids.includes(op.id)), 'refused');
      return () => {};
    });
  }
  commit({ reset, dropLists = [], dropItems = [], lists, items, sent, refused, meta }) {
    return this.tx('readwrite', s => {
      if (reset) { s('lists').clear(); s('items').clear(); }
      for (const id of dropLists) s('lists').delete(id);
      for (const id of dropItems) s('items').delete(id);
      for (const l of lists) s('lists').put(l);
      for (const i of items) s('items').put(i);
      for (const k of sent) s('waiting').delete(k);
      const old = s('meta').get('meta');
      old.onsuccess = () => {
        if (old.result?.epoch !== meta.epoch) s('waiting').openCursor().onsuccess = e => { const c = e.target.result; if (c) { c.update(noBase(c.value)); c.continue(); } };
        s('meta').put(meta, 'meta');
      };
      if (refused.length) { const r = s('meta').get('refused'); r.onsuccess = () => s('meta').put([...(r.result ?? []), ...refused], 'refused'); }
      return () => {};
    });
  }
  setMeta(meta) { return this.tx('readwrite', s => { s('meta').put(meta, 'meta'); return () => {}; }); }
  /** Signing in or out: remove the lists from this phone. Waiting edits stay only for the same person. */
  wipe(meta, keepWaiting) {
    return this.tx('readwrite', s => {
      s('lists').clear(); s('items').clear();
      if (!keepWaiting) { s('waiting').clear(); s('meta').delete('refused'); }
      s('meta').put({ cursor: 0, epoch: '', ...meta }, 'meta');
      return () => {};
    });
  }
}
