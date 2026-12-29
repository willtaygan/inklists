// The phone's half of syncing: what the server last said, plus this phone's edits still waiting to go.
// No screen code, so the tests drive exactly what the phones run.

export const newId = () => crypto.randomUUID?.() ?? [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join('');

/** Half an emoji, left by a cut-off paste, makes the server refuse the whole request: send a stand-in for it. */
const whole = op => ({ ...op, set: Object.fromEntries(Object.entries(op.set).map(([k, v]) => [k, typeof v === 'string' ? v.replace(/\p{Cs}/gu, '\ufffd') : v])) });

/** Apply one waiting edit to a copy of the rows, the way the server will if nobody else changed them. */
function overlay(rows, op) {
  const map = rows[op.type];
  const row = map.get(op.target);
  if (op.create) {
    if (!row) map.set(op.target, { id: op.target, created_at: op.made_at, ...(op.type === 'item' ? { list: op.list, done: false, deleted: false } : { archived: false }), ...op.set });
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
    Object.assign(this, { storage, send, clock, meta: { cursor: 0, epoch: '', me: null }, lists: new Map(), items: new Map(), waiting: [] });
  }

  async load() {
    const s = await this.storage.read();
    this.meta = { cursor: 0, epoch: '', me: null, ...s.meta };
    this.lists = new Map(s.lists.map(l => [l.id, l]));
    this.items = new Map(s.items.map(i => [i.id, i]));
    this.waiting = s.waiting; // [{ key, op }] in the order they were made
  }

  /** What to show: the server's rows with this phone's waiting edits on top. */
  view() {
    const rows = { list: new Map(this.lists), item: new Map(this.items) };
    for (const { op } of this.waiting) overlay(rows, op);
    return { lists: rows.list, items: rows.item };
  }

  /** Save an edit on the phone. It is safe once this resolves, with or without a signal. */
  async edit(changes) {
    const ops = changes.map(c => ({ id: newId(), made_at: this.clock(), base: this.meta.cursor, ...c }));
    const rows = await this.storage.add(ops);
    this.waiting.push(...rows.filter(r => !this.waiting.some(w => w.key === r.key)));
    return ops;
  }

  /** Send what is waiting and collect what is new. Returns the ids of items other people changed. */
  async sync() {
    for (const seen = new Set(); ;) {
      await this.load(); // another tab may have sent or added something
      const batch = this.waiting.slice(0, 200);
      const reply = await this.send({ epoch: this.meta.epoch, cursor: this.meta.cursor, now: this.clock(), ops: batch.map(w => whole(w.op)) });
      const me = reply.me ?? this.meta.me;
      if (!reply.reset) for (const i of reply.items) if (i.changed_by !== me?.id) seen.add(i.id);
      await this.storage.commit({ reset: reply.reset, lists: reply.lists, items: reply.items, sent: batch.map(w => w.key),
        meta: { cursor: reply.cursor, epoch: reply.epoch, me } });
      await this.load();
      if (batch.length < 200) return seen;
    }
  }
}

/** Same behaviour as IdbStorage, in memory: for tests. */
export class MemoryStorage {
  constructor() { this.s = { meta: {}, lists: new Map(), items: new Map(), waiting: [] }; this.key = 0; }
  async read() { return structuredClone({ meta: this.s.meta, lists: [...this.s.lists.values()], items: [...this.s.items.values()], waiting: this.s.waiting }); }
  async add(ops) { const rows = ops.map(op => ({ key: ++this.key, op })); this.s.waiting.push(...structuredClone(rows)); return rows; }
  async commit({ reset, lists, items, sent, meta }) {
    if (reset) { this.s.lists.clear(); this.s.items.clear(); }
    for (const l of lists) this.s.lists.set(l.id, l);
    for (const i of items) this.s.items.set(i.id, i);
    this.s.waiting = this.s.waiting.filter(w => !sent.includes(w.key));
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
      const lists = s('lists').getAll(), items = s('items').getAll(), ops = s('waiting').getAll(), keys = s('waiting').getAllKeys(), meta = s('meta').get('meta');
      return () => ({ meta: meta.result ?? {}, lists: lists.result, items: items.result, waiting: ops.result.map((op, i) => ({ key: keys.result[i], op })) });
    });
  }
  add(ops) {
    return this.tx('readwrite', s => {
      const rs = ops.map(op => s('waiting').add(op));
      return () => rs.map((r, i) => ({ key: r.result, op: ops[i] }));
    });
  }
  commit({ reset, lists, items, sent, meta }) {
    return this.tx('readwrite', s => {
      if (reset) { s('lists').clear(); s('items').clear(); }
      for (const l of lists) s('lists').put(l);
      for (const i of items) s('items').put(i);
      for (const k of sent) s('waiting').delete(k);
      s('meta').put(meta, 'meta');
      return () => {};
    });
  }
  /** Signing in or out: remove the lists from this phone. Waiting edits stay only for the same person. */
  wipe(meta, keepWaiting) {
    return this.tx('readwrite', s => {
      s('lists').clear(); s('items').clear();
      if (!keepWaiting) s('waiting').clear();
      s('meta').put({ cursor: 0, epoch: '', ...meta }, 'meta');
      return () => {};
    });
  }
}
