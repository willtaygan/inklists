import { Store, IdbStorage, newId, tidy } from '/core.js';

const $ = id => document.getElementById(id);
const screen = $('screen'), toast = $('toast'), dialog = $('dialog');
/** Build an element. Text is always set as text, never as HTML. */
function h(tag, props = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === false) continue;
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else e.setAttribute(k, v === true ? '' : v);
  }
  e.append(...children.flat().filter(c => c !== null && c !== undefined));
  return e;
}

class Refused extends Error { constructor(r) { super(r.message); Object.assign(this, r); } }
async function api(path, body = {}) {
  let r;
  try {
    r = await fetch(`/api/v1/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(15000) });
    r = { status: r.status, ...await r.json() };
  } catch { throw new Refused({ status: 0, message: 'There is no connection. Try again when you have a signal.' }); }
  if (!r.ok) throw new Refused(r);
  return r;
}

const storage = new IdbStorage();
const store = new Store(storage, body => api('sync', body));
const tabs = 'BroadcastChannel' in window ? new BroadcastChannel('inklists') : null;
const alone = work => navigator.locks ? navigator.locks.request('inklists-sync', work) : work();
const deviceName = () => /iPhone/.test(navigator.userAgent) ? 'iPhone' : /iPad/.test(navigator.userAgent) ? 'iPad'
  : /Android/.test(navigator.userAgent) ? 'Android phone' : /Mac/.test(navigator.userAgent) ? 'Mac' : 'Computer';
const isApp = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const signedIn = () => !!store.meta.me && !store.meta.signed_out;

// ---- Keeping in step: every 3 seconds while on screen, at once after an edit, slower when it fails ----
let timer, running = false, again = false, failures = 0, problem = '';
async function pump() {
  if (running) { again = true; return; }
  if (!signedIn()) return;
  clearTimeout(timer);
  running = true;
  const { since } = store.meta;
  try {
    do {
      again = false;
      const before = store.meta.cursor;
      await alone(() => store.sync());
      if (store.meta.cursor !== before) tabs?.postMessage('changed');
    } while (again);
    failures = 0; problem = '';
  } catch (e) {
    if (e.status === 401) await signedOut(since);
    else { failures++; problem = e.status === 0 ? 'Offline' : 'InkLists is not answering'; }
  } finally {
    running = false;
    refresh();
    if (!document.hidden && signedIn()) timer = setTimeout(pump, failures ? Math.min(30000, 3000 * 2 ** (failures - 1)) : 3000);
  }
}
/** Another tab changed something. If it signed in or out, this one has to draw another screen, but not over an open invite. */
let drawnFor;
const whose = () => signedIn() ? store.meta.since ?? '' : null;
tabs?.addEventListener('message', async () => {
  await store.load();
  if (whose() === drawnFor) return refresh();
  if (/^#(invite|confirm)=/.test(location.hash)) { drawnFor = whose(); refresh(); } else go();
  pump();
});
addEventListener('online', pump);

/** This phone was signed out: take the lists off it, but keep unsent edits for the same person.
 *  @param since the sign-in that was refused: a late refusal must not end a newer one. */
async function signedOut(since) {
  const over = await alone(async () => {
    await store.load();
    if (store.meta.since !== since) return false;
    await storage.wipe({ me: store.meta.me, signed_out: true }, true);
    return true;
  });
  await store.load();
  if (!over) return;
  tabs?.postMessage('changed');
  go();
}
/** Edits that signing out, or in as someone else, would drop: not sent yet, or refused and not read yet. */
const unsaved = () => store.waiting.length + store.lost().length;
/** Ask before dropping them, and again if another window added more meanwhile. */
async function mayDrop(question) {
  for (let agreed = 0; ;) {
    await store.load();
    const n = unsaved();
    if (n <= agreed) return true;
    if (!confirm(question(n))) return false;
    agreed = n;
  }
}
/** @param request signs in. No window syncs from before it until the lists here are the new person's, or one person's edits
 *  would go out under the other's cookie. The phone counts as signed out meanwhile, in case the app is closed halfway. */
async function enter(request) {
  let kept;
  try {
    kept = await alone(async () => {
      await store.load();
      const before = store.meta, was = before.me;
      if (signedIn()) { await storage.setMeta({ ...before, signed_out: true }); tabs?.postMessage('changed'); }
      let person;
      try { ({ person } = await request()); } catch (e) {
        if (e.status) await storage.setMeta(before); // no answer at all: nobody knows whose the cookie is now
        throw e;
      }
      const same = was?.id === person.id || was?.name.toLowerCase() === person.name.toLowerCase(); // removed and invited again
      const stop = was && !same && !await mayDrop(n => `${n} ${n === 1 ? 'change' : 'changes'} made on this phone by ${was.name} ${n === 1 ? 'is' : 'are'} not saved in InkLists. Sign in as ${person.name} and lose ${n === 1 ? 'it' : 'them'}?`);
      await storage.wipe(stop ? { me: was, signed_out: true } : { me: person, since: newId() }, stop || same);
      if (stop) await api('logout').catch(() => {}); // in here, so that a late answer cannot end the next sign-in
      return stop ? was : null;
    });
  } catch (e) {
    await store.load();
    tabs?.postMessage('changed');
    pump();
    throw e;
  }
  await store.load();
  tabs?.postMessage('changed');
  if (kept) {
    history.replaceState(null, '', '/#/');
    return go();
  }
  navigator.storage?.persist?.();
  history.replaceState(null, '', '/#/');
  go();
  pump();
}

// ---- Edits and Undo ----
let toastTimer;
function say(message, undo) {
  clearTimeout(toastTimer);
  steady(() => {
    toast.replaceChildren(h('span', {}, message), ...(undo ? [h('button', { onclick: async () => { toast.hidden = true; await undo(); } }, 'Undo')] : []));
    toast.hidden = false;
  });
  toastTimer = setTimeout(() => steady(() => { toast.hidden = true; }), 8000);
}
/** Go to another screen and say there what was done. Must come after go() has drawn it. */
function goAndSay(to, message, undo) {
  if ((location.hash || '#/') === to) return say(message, undo); // already there: no hashchange will come
  const was = places(); // saving may have taken a while, and a tap may be on its way to what is here
  addEventListener('hashchange', () => { before.push({ at: performance.now(), was }); say(message, undo); }, { once: true });
  open(to);
}
async function edit(changes) {
  let ops;
  try { ops = await store.edit(changes); } catch { say('This phone could not save that. Free some space and try again.'); throw new Error('not saved'); }
  tabs?.postMessage('changed');
  refresh();
  pump();
  return ops;
}
/** Edit items and offer Undo, which leaves alone anything someone else has changed since. */
async function editWithUndo(message, changes, back) {
  const ops = await edit(changes);
  say(message, () => edit(ops.map(o => ({ type: 'item', target: o.target, set: back, undoes: o.id }))));
}

// ---- Screens ----
let refresh = () => {}, news = new Set();
store.onchange = ids => steady(() => { for (const id of ids) news.add(id); paintLost(); refresh(); });
/** What the server could not keep, on every screen until the person has read it: this phone may hold the only copy. */
let painted = '[]';
function paintLost() {
  const box = $('lost'), all = signedIn() ? store.lost() : [], now = JSON.stringify(all);
  if (now === painted) return; // nothing under a finger is replaced
  painted = now;
  box.hidden = !all.length;
  box.replaceChildren(...(all.length ? [h('h2', {}, 'Not saved'),
    h('p', {}, 'InkLists could not keep these changes. The list or item may be gone, or no longer shared with you. Add them again if you still need them.'),
    h('ul', {}, all.map(({ type, set, about }) => {
      const name = set.text ?? set.name ?? about.text ?? (type === 'list' ? 'A list' : 'An item');
      const what = [set.done && 'completed', set.archived && 'archived', set.deleted && 'removed'].filter(Boolean).map(w => `, ${w}`).join('');
      return h('li', {}, h('span', {}, `${name}${type === 'item' && about.list ? ` (${about.list})` : ''}${what}`));
    })),
    h('button', { class: 'main', onclick: () => store.forgetLost().then(() => tabs?.postMessage('changed')) }, 'OK')] : []));
}
const settling = new Set(); // just completed here: stays put long enough to see the line, and until the tapping stops
let settle;
const statusLine = () => h('div', { id: 'status', role: 'status', hidden: true });
function paintStatus() {
  const n = store.waiting.length, s = $('status');
  if (!s) return;
  const text = !problem ? '' : n ? `${problem}. ${n} ${n === 1 ? 'change' : 'changes'} will be sent later.` : `${problem}. Showing what this phone last saw.`;
  s.hidden = !text;
  write(s, text);
}
/** Update a list in place, so nothing under a finger is replaced and focus is kept. */
function patch(ul, rows, make, update) {
  const old = new Map([...ul.children].map(li => [li.dataset.id, li]));
  rows.forEach((row, i) => {
    let li = old.get(row.id);
    if (!li) { li = make(row); li.dataset.id = row.id; }
    old.delete(row.id);
    update(li, row);
    if (ul.children[i] !== li) ul.insertBefore(li, ul.children[i] ?? null);
  });
  for (const li of old.values()) li.remove();
}
const byAge = (a, b) => a.created_at - b.created_at || (a.id < b.id ? -1 : 1);
function show(title, ...parts) {
  document.title = title ? `${title} – InkLists` : 'InkLists';
  screen.replaceChildren(...parts.filter(p => p));
}
const link = (label, to) => h('button', { class: 'link', onclick: () => open(to) }, label);
const back = (to = '#/', label = 'All lists') => h('button', { class: 'link back', onclick: () => open(to) }, label);

/** What is under the finger lights up. Not at once, or it would flash whenever someone starts to scroll; and a tap that was
 *  over before that still shows for a moment. */
let pressed, soon;
const unpress = () => { clearTimeout(soon); pressed?.classList.remove('pressed'); pressed = null; };
document.addEventListener('pointerdown', e => {
  unpress();
  const b = e.button ? null : e.target.closest('button:enabled, .pick');
  if (!b) return;
  pressed = b.matches('.tick, li > .open') ? b.parentElement : b;
  soon = setTimeout(() => pressed.classList.add('pressed'), 80);
});
document.addEventListener('pointerup', e => {
  const b = pressed;
  if (!b?.contains(document.elementFromPoint(e.clientX, e.clientY))) return unpress();
  clearTimeout(soon);
  b.classList.add('pressed');
  soon = setTimeout(unpress, 120);
});
document.addEventListener('pointercancel', unpress); // it became a scroll
addEventListener('blur', unpress);

/** A double tap is one tap: a quick second one at the same place does nothing if something else is there by now, whatever moved,
 *  opened or closed. Nor does a third: a burst is held against what its first tap was on. */
let tapped = { at: -1000 };
const TAPPED = 'button, .pick', thing = e => e?.closest(TAPPED) ?? e;
document.addEventListener('click', e => {
  if (!e.detail) return; // from the keyboard
  const { at, x, y, on } = tapped, burst = e.timeStamp - at < 500 && Math.hypot(e.clientX - x, e.clientY - y) < 30;
  tapped = burst ? { at: e.timeStamp, x, y, on } : { at: e.timeStamp, x: e.clientX, y: e.clientY, on: thing(e.target) };
  if (burst && !e.target.closest('.back') && thing(document.elementFromPoint(x, y)) !== on) { e.stopPropagation(); e.preventDefault(); } // two steps back, in a hurry, are meant
}, true);

/** News, a lost signal or one's own last tap can move the page, or put the message with Undo over it or take that away. A tap in
 *  that instant was meant for what was there before, so for a moment a tap does nothing where something else was. */
let before = []; // what could be tapped, and where, until just now
const places = () => [...document.querySelectorAll('#lost button, #screen :is(button, .pick, :not(.pick) > input), #toast, #toast button')].map(e => [e, e.getBoundingClientRect()]);
function steady(draw) {
  const was = places();
  draw();
  const is = new Map(places()), now = performance.now();
  before = before.filter(b => now - b.at < 300);
  if (was.some(([e, r]) => !(Math.abs(r.top - is.get(e)?.top) < 1))) before.push({ at: now, was });
}
document.addEventListener('click', e => {
  const b = e.detail && e.target.closest(TAPPED), x = e.clientX, y = e.clientY, now = performance.now();
  const here = ([, r]) => x >= r.left && x < r.right && y >= r.top && y < r.bottom;
  const other = was => { const top = was.filter(here).at(-1); return top && top[0] !== b; }; // the message lies over the page, and comes last
  if (b && !dialog.contains(b) && before.some(({ at, was }) => now - at < 300 && other(was))) { e.stopPropagation(); e.preventDefault(); }
}, true);

/** Back first closes an open box, and asks before it drops a choice that was not saved. For that, those add a step
 *  of their own to the browser's history. When it is no longer needed, the next page takes its place or Back skips it. */
let step = !!history.state?.step, unsavedChoice = false;
const addStep = () => { if (!step) history.pushState({ step: true }, ''); step = true; };
/** @type false, true, or 'sent' while nobody knows whether the server has it */
const mayLeave = () => !unsavedChoice || confirm(unsavedChoice === 'sent' ? 'Leave now? The change may already be saved. The line under the list’s name shows who sees it.' : 'Leave without saving? Who sees this list stays as it was.');
function open(to) {
  if (!mayLeave()) return;
  if (!step) { location.hash = to; return; }
  step = false;
  history.replaceState(null, '', to);
  dispatchEvent(new Event('hashchange'));
}
let drawnAt;
addEventListener('popstate', () => {
  const was = step;
  step = !!history.state?.step;
  if (!was || step || location.hash !== drawnAt) return;
  if (dialog.open) return close();
  if (!mayLeave()) return addStep();
  unsavedChoice = false;
  history.back();
});

/** Only what differs is written: Safari drops a tap when the words under the finger are replaced, even by the same ones. */
const write = (e, text) => { if (e.textContent !== text) e.textContent = text; };

function go() {
  drawnFor = whose(); drawnAt = location.hash; unsavedChoice = false;
  if (dialog.open) dialog.close();
  toast.hidden = true;
  scrollTo(0, 0);
  const at = location.hash;
  const [, page, id] = at.split('/');
  refresh = () => {};
  if (at.startsWith('#invite=')) return welcome(at.slice(8));
  if (at.startsWith('#confirm=')) return confirmScreen(at.slice(9));
  if (!signedIn()) return page === 'forgot' ? forgotScreen() : signIn();
  draw(page, id);
  const paint = refresh; // from here on; what a page starts with can be tapped at once
  refresh = () => steady(paint);
}
function draw(page, id) {
  if (page === 'list') return listScreen(id);
  if (page === 'sharing') return sharingScreen(id);
  if (page === 'removed') return removedScreen(id);
  if (page === 'archived') return listsScreen(true);
  if (page === 'settings') return settingsScreen(id);
  return listsScreen(false);
}
addEventListener('hashchange', go);

const svg = (...paths) => {
  const make = (tag, props) => { const e = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const k in props) e.setAttribute(k, props[k]); return e; };
  const e = make('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true' });
  e.append(...paths.map(d => make('path', d)));
  return e;
};
const pencil = () => svg({ d: 'M4 20l1-4.5L16.5 4 20 7.5 8.5 19z' }, { d: 'M14 6.5 17.5 10' });
/** The eye: open when the password can be shown, crossed out while it shows. */
const eyeIcon = () => svg({ d: 'M2 12s3.5-6.5 10-6.5S22 12 22 12s-3.5 6.5-10 6.5S2 12 2 12z' }, { d: 'M9 12a3 3 0 1 0 6 0 3 3 0 1 0-6 0' }, { class: 'slash', d: 'M4 20 20 4' });
/** A password box with an eye to see what was typed. Sending the form or leaving the app hides it again. */
function passwordBox(label, props) {
  const id = `box-${props.name}`;
  const input = h('input', { id, type: 'password', required: true, autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false', ...props });
  const eye = h('button', { type: 'button', class: 'eye', 'aria-describedby': `${id}-label`, onpointerdown: e => e.preventDefault() }, eyeIcon()); // keeps the keyboard up
  const set = shown => { input.type = shown ? 'text' : 'password'; eye.setAttribute('aria-label', shown ? 'Hide password' : 'Show password'); };
  eye.addEventListener('click', () => set(input.type === 'password'));
  input.addEventListener('hide', () => set(false));
  set(false);
  return h('div', { class: 'field' }, h('label', { for: id, id: `${id}-label` }, label), h('div', { class: 'pass' }, input, eye));
}
const hidePasswords = () => { for (const i of document.querySelectorAll('.pass input')) i.dispatchEvent(new Event('hide')); };
addEventListener('pagehide', hidePasswords);

function form(onsubmit, button, ...fields) {
  const error = h('p', { class: 'error', role: 'alert' }), submit = h('button', { class: 'main', type: 'submit' }, button);
  return h('form', { onsubmit: async e => {
    e.preventDefault();
    submit.disabled = true; error.textContent = '';
    hidePasswords();
    try { await onsubmit(Object.fromEntries(new FormData(e.target))); } catch (x) { error.textContent = x.message; }
    submit.disabled = false;
  } }, ...fields, error, submit);
}
function signIn() {
  const n = unsaved(), me = store.meta.me;
  show('', h('h1', {}, 'InkLists'), me && n ? h('p', {}, `${n} ${n === 1 ? 'change' : 'changes'} by ${me.name} ${n === 1 ? 'is' : 'are'} not saved yet. Sign in as ${me.name} to keep ${n === 1 ? 'it' : 'them'}.`) : me ? h('p', {}, `${me.name} was signed out on this device.`) : null, form(
    async ({ name, password }) => enter(() => api('login', { name, password, device: deviceName() })), 'Sign in',
    h('label', {}, 'Username', h('input', { name: 'name', autocomplete: 'username', autocapitalize: 'words', autocorrect: 'off', spellcheck: 'false', required: true })),
    passwordBox('Password', { name: 'password', autocomplete: 'current-password' })),
  link('Forgot password?', '#/forgot'),
  h('p', { class: 'soft' }, 'New here? Ask the person who runs your family’s InkLists for an invite link.'));
}
/** The same words whoever it is: a stranger must not learn here who has an account or an address. */
function forgotScreen() {
  const other = 'No email? Ask the person who runs your family’s InkLists for a link to choose a new password.';
  show('Forgot password', back('#/', 'Sign in'), h('h1', {}, 'Forgot password'), form(async ({ name }) => {
    const here = drawnAt;
    if (name.includes('@') && !name.includes(' ')) throw new Error('Type your username here, not your email address.');
    await api('password/forgot', { name });
    if (location.hash !== here || signedIn()) return;
    show('Forgot password', back('#/', 'Sign in'), h('h1', {}, 'Look in your email'), h('p', { role: 'status' }, `If ${name} has added an email address to InkLists, a link is on its way there. It works once, for 1 hour. It can take a few minutes, and may be in the spam folder.`), h('p', { class: 'soft' }, other));
  }, 'Email me a link', h('p', {}, 'InkLists can email you a link to choose a new password, if you added your address in Settings before.'),
  h('label', {}, 'Username', h('input', { name: 'name', autocomplete: 'username', autocapitalize: 'words', autocorrect: 'off', spellcheck: 'false', required: true, value: store.meta.me?.name }))), h('p', { class: 'soft' }, other));
}
/** Use the invite. If it was used up by a try whose answer got lost, the password was saved then: sign in with it. */
async function accept(invite, name, password) {
  const device = deviceName();
  try { return await api('invite/accept', { invite, password, device }); } catch (e) {
    if (e.status !== 410) throw e;
    return api('login', { name, password, device }).catch(x => { throw x.status === 401 ? e : x; });
  }
}
async function welcome(invite) {
  show('', h('h1', {}, 'InkLists'), h('p', {}, 'Opening your link…'));
  const here = location.hash, user = () => signedIn() ? store.meta.me.name : null;
  let name, reset, can_send;
  try { ({ name, reset, can_send } = await api('invite/check', { invite })); } catch (e) {
    if (location.hash !== here) return;
    const on = link('', '#/');
    refresh = () => { write(on, user() ? 'Open my lists' : 'Go to sign in'); };
    refresh();
    return show('', h('h1', {}, 'InkLists'), h('p', { class: 'error' }, e.message), e.status === 410 ? on : h('button', { class: 'main', onclick: () => welcome(invite) }, 'Try again'));
  }
  if (location.hash !== here) return; // left meanwhile
  const other = h('div', { class: 'hint' });
  let drawn;
  refresh = () => { // someone may sign in or out in another window
    const me = user(), was = store.meta.me?.name, now = `${me} ${was}`;
    if (now === drawn) return;
    drawn = now;
    other.hidden = !was || was.toLowerCase() === name.toLowerCase();
    // A try that got no answer leaves nobody signed in: see enter().
    other.replaceChildren(...(me ? [h('p', {}, `This link is for ${name}. You are signed in as ${me} on this device. If you go on, ${me} is signed out here.`), link(`Stay signed in as ${me}`, '#/')]
      : [h('p', {}, `This link is for ${name}. ${was} is signed out on this device.`), link(`Sign in as ${was}`, '#/')]));
  };
  refresh();
  show('', h('h1', {}, `Hello, ${name}`), other, h('p', {}, 'Your username is ', h('strong', {}, name), '. ', reset ? 'Choose a new password. Your other devices will be signed out.' : 'Choose a password. Later you will sign in with both.'), form(
    async ({ password, again, email }) => {
      if (password !== again) { $('box-again').focus(); throw new Error('The two passwords are not the same. Tap the eyes to compare them.'); }
      await enter(() => accept(invite, name, password));
      email = email?.trim();
      const { since, me } = store.meta;
      if (!email || !signedIn() || me.name !== name) return;
      // They are in by now, so a problem with the address is only told, not something to do the page over for.
      try { await api('email/change', { email, password }); } catch (e) { return say(`Your email address was not saved. ${e.message} You can add it in Settings.`); }
      if (store.meta.since === since) recheckMail();
    }, 'Save and open my lists',
    h('input', { name: 'name', autocomplete: 'username', value: name, readonly: true, hidden: true }),
    passwordBox('New password, at least 8 characters', { name: 'password', autocomplete: 'new-password', minlength: 8 }),
    passwordBox('The same password again', { name: 'again', autocomplete: 'new-password' }),
    can_send && !reset ? h('label', {}, 'Email address (optional)', h('input', { name: 'email', type: 'email', autocomplete: 'email', maxlength: 254 }), h('small', { class: 'soft' }, 'Only for a link when you forget your password.')) : ''));
}

/** In a box of its own. Being signed out meanwhile closes it. */
const inBox = work => {
  const { since } = store.meta;
  return async values => { const f = dialog.firstChild; try { await work(values, () => dialog.open && dialog.firstChild === f); } catch (e) { if (e.status === 401) return signedOut(since); throw e; } };
};
const cancel = () => h('div', { class: 'bar' }, h('button', { class: 'link', onclick: close }, 'Cancel'));
/** Your own address, for a forgotten password. It counts once the link sent to it is opened. @param draw shows that where this was opened from */
const askEmail = (address, draw) => { const { me } = store.meta; return ask(h('h2', {}, 'Your email'), form(inBox(async ({ email, password }, open) => {
  try { await api('email/change', { email, password }); } finally { draw(); } // also without an answer: the link may have been sent
  if (open()) close();
  say(`A link is on its way to ${email.trim()}. Open it to confirm the address. It may be in the spam folder.`);
}), 'Send me a link', h('input', { name: 'name', autocomplete: 'username', value: me.name, readonly: true, hidden: true }), // whose password it is, for the phone that keeps it
h('label', {}, 'Email address', h('input', { name: 'email', type: 'email', autocomplete: 'email', required: true, maxlength: 254, value: address ?? '' })),
passwordBox('Your InkLists password', { name: 'password', autocomplete: 'current-password' })), cancel()); };
/** On the lists page until an address is confirmed. "Not now" hides it until the app is opened again. */
let mailLater = false, recheckMail = () => {};
function mailNotice() {
  const box = h('div', { class: 'hint', hidden: true });
  let last = 0, settled = false; // confirmed, or there is no mailbox: no need to ask again
  const check = async () => {
    const mine = ++last, { since } = store.meta, mail = mailLater ? null : await api('email').catch(() => null); // without a signal it can wait
    if (mine !== last || mailLater || !box.isConnected || store.meta.since !== since) return;
    settled = !!mail && (!mail.can_send || !!mail.email);
    const button = (words, work) => h('button', { class: 'link', onclick: work }, words), { waiting } = mail ?? {};
    steady(() => {
      box.hidden = !mail || settled;
      if (!box.hidden) box.replaceChildren(h('p', {}, h('strong', {}, waiting ? 'Confirm your email' : 'Add your email')),
        h('p', {}, waiting ? `Open the link we sent to ${waiting}. It may be in the spam folder.` : 'If you forget your password, InkLists can then send you a link.'),
        h('div', { class: 'bar' }, button(waiting ? 'Send again or change' : 'Add email', () => askEmail(waiting, check)), button('Not now', () => { mailLater = true; box.hidden = true; })));
    });
  };
  recheckMail = () => { if (box.isConnected && !settled && !mailLater) check(); };
  return [box, check];
}
/** A tap is asked for, because some mail programs open links by themselves to look at them. */
function confirmScreen(token) {
  const lists = () => link(signedIn() ? 'Open my lists' : 'Go to sign in', '#/');
  show('', h('h1', {}, 'InkLists'), h('p', {}, 'Use this email address for InkLists? It is only for a link when you forget your password.'), form(async () => {
    const here = location.hash;
    let done;
    try { done = await api('email/confirm', { token }); } catch (e) { if (e.status !== 410) throw e; if (location.hash === here) show('', h('h1', {}, 'InkLists'), h('p', { class: 'error', role: 'alert' }, e.message), lists()); return; }
    if (location.hash === here) show('', h('h1', {}, 'Thank you'), h('p', { role: 'status' }, `${done.email} is confirmed for ${done.name}.`), lists());
  }, 'Confirm my email'));
}

/** Text that is too long is not cut off without a word: the browser says so by the box, and all of it stays there. */
function limit(box, max) {
  const check = () => { const over = [...tidy(box.value)].length - max; box.setCustomValidity(over > 0 ? `That is ${over} ${over === 1 ? 'character' : 'characters'} too long. The most is ${max}.` : ''); };
  box.addEventListener('input', check);
  return box;
}
function addRow(label, add, button = 'Add', max = 500) {
  const input = limit(h('input', { 'aria-label': label, placeholder: label, enterkeyhint: 'done', autocomplete: 'off', autocapitalize: 'sentences' }), max);
  return h('form', { class: 'add', onsubmit: async e => {
    e.preventDefault();
    const text = tidy(input.value);
    if (!text) return;
    input.value = '';
    try { await add(text); } catch { input.value ||= text; } // unless the next one is being typed
    input.scrollIntoView({ block: 'nearest' });
  } }, input, h('button', { class: 'main', type: 'submit', onpointerdown: e => e.preventDefault() }, button));
}

let fresh; // a list just made here: its page opens with the cursor in the box
function listsScreen(archived) {
  const ul = h('ul'), empty = h('p', { class: 'soft' });
  const more = link('Archived lists', '#/archived');
  const iosTab = !isApp && /iPhone|iPad/.test(navigator.userAgent) && !localStorage.getItem('hint-seen');
  const hint = iosTab && !archived && h('div', { class: 'hint' }, h('p', {}, h('strong', {}, 'Put InkLists on your Home Screen')),
    h('p', {}, 'Tap Safari’s Share button (the square with an arrow), then Add to Home Screen. Open it from there and sign in once more. It then works without a signal.'),
    h('button', { class: 'link', onclick: e => { localStorage.setItem('hint-seen', '1'); e.target.parentElement.remove(); } }, 'Got it'));
  const [notice, checkMail] = archived ? [] : mailNotice();
  show(archived ? 'Archived lists' : '',
    h('div', { class: 'bar' }, archived ? back() : h('span', {}), link('Settings', '#/settings')),
    h('h1', {}, archived ? 'Archived lists' : 'Lists'), statusLine(), hint || null, notice ?? null, ul, empty,
    ...(archived ? [] : [addRow('New list', async name => {
      const id = newId();
      await edit([{ type: 'list', target: id, create: true, set: { name } }]);
      fresh = id;
      open(`#/list/${id}`);
    }, 'Add', 80), more]));
  refresh = () => {
    paintStatus();
    const v = store.view(), left = new Map(); // of each list with items: how many are open
    for (const i of v.items.values()) if (!i.deleted) left.set(i.list, (left.get(i.list) ?? 0) + (i.done ? 0 : 1));
    const lists = [...v.lists.values()].filter(l => l.archived === archived).sort(byAge);
    empty.hidden = lists.length > 0;
    more.hidden = ![...v.lists.values()].some(l => l.archived);
    write(empty, archived ? 'No archived lists.' : more.hidden ? 'No lists yet. Name your first one below, like “Groceries”.' : 'No lists here. Look in Archived lists below, or name a new one.');
    patch(ul, lists, l => h('li', {}, h('button', { class: 'open goes', onclick: () => open(`#/list/${l.id}`) }, h('span'), h('span', { class: 'soft' }))),
      (li, l) => { const [a, b] = li.firstChild.children, n = left.get(l.id), words = n === 0 ? 'All done' : 'Empty'; write(a, l.name); write(b, n ? `${n}` : words); li.firstChild.setAttribute('aria-label', `${l.name} ${n ? `${n} left` : words}`); }); // a number alone says little when read aloud
  };
  refresh();
  checkMail?.();
}

function listScreen(id) {
  if (!store.view().lists.has(id)) {
    show('', back(), h('p', {}, 'This list is not on this phone. It may be new, or no longer shared with you.'), statusLine());
    refresh = () => { paintStatus(); if (store.view().lists.has(id)) go(); };
    return paintStatus();
  }
  const title = h('h1'), todo = h('ul', { 'aria-label': 'To get' }), done = h('ul', { 'aria-label': 'Completed' });
  const mine = () => [...store.view().items.values()].filter(i => i.list === id && !i.deleted).sort(byAge);
  const clear = h('button', { class: 'link', onclick: () => {
    const all = mine().filter(i => i.done);
    editWithUndo(`Cleared ${all.length} ${all.length === 1 ? 'item. For 30 days, List settings can restore it' : 'items. For 30 days, List settings can restore them'}.`, all.map(i => ({ type: 'item', target: i.id, set: { deleted: true }, only_if_done: true })), { deleted: false });
  } }, 'Clear completed');
  // Each device remembers whether the completed items are shown.
  const shown = () => localStorage.getItem('show-completed') === '1';
  const count = h('h2'), box = h('div', { id: 'completed' }, done, clear), allDone = h('p', { class: 'soft' }, 'Everything here is completed.');
  const flip = h('button', { class: 'link', 'aria-controls': 'completed', onclick: () => { localStorage.setItem('show-completed', shown() ? '0' : '1'); refresh(); } });
  const bar = h('div', { class: 'bar' }, count, flip), completed = h('section', {}, bar, box);
  bar.addEventListener('animationend', () => bar.classList.remove('news'));
  const note = h('div', { class: 'bar' }, h('p', { class: 'soft' }, 'This list is archived.'), h('button', { class: 'link', onclick: () => archive(id, false) }, 'Bring back'));
  const who = link('', `#/sharing/${id}`), up = h('button', { class: 'link back', onclick: () => open(store.view().lists.get(id)?.archived ? '#/archived' : '#/') });
  show('List', h('div', { class: 'bar' }, up),
    title, who, statusLine(), note, todo, allDone,
    addRow('Add an item', text => edit([{ type: 'item', target: newId(), create: true, list: id, set: { text } }])), completed,
    h('button', { class: 'open goes settings', onclick: () => listMenu(id) }, 'List settings'));

  const make = i => {
    const li = h('li', {}, h('button', { class: 'tick', role: 'checkbox', onclick: e => toggle(i.id, e.detail) }, h('span')), h('button', { class: 'pencil', onclick: () => editItem(i.id) }, pencil()));
    li.addEventListener('animationend', () => li.classList.remove('news'));
    return li;
  };
  const update = (li, i) => {
    li.classList.toggle('done', i.done);
    li.firstChild.setAttribute('aria-checked', i.done);
    li.firstChild.setAttribute('aria-label', i.text);
    li.lastChild.setAttribute('aria-label', `Edit ${i.text}`);
    const words = li.firstChild.firstChild;
    write(words, i.text);
    if (news.delete(i.id)) li.classList.add('news');
  };
  function toggle(itemId, tapped) {
    const i = store.view().items.get(itemId);
    if (!i) return;
    if (i.done) return edit([{ type: 'item', target: itemId, set: { done: false } }]);
    settling.add(itemId);
    clearTimeout(settle);
    settle = setTimeout(() => { settling.clear(); refresh(); }, tapped ? 2000 : 700); // longer than most people take to tap the next one; from the keyboard, the next one gets the focus then
    return editWithUndo('Completed', [{ type: 'item', target: itemId, set: { done: true } }], { done: false });
  }
  /** Draw the items. If the one with the focus moves away, the next one gets it, so a keyboard can go on from there. */
  function rows(staying, leaving) {
    const li = document.activeElement?.closest('#screen li'), ul = li?.parentElement, ids = ul ? [...ul.children].map(x => x.dataset.id) : [];
    patch(todo, staying, make, update);
    patch(done, leaving, make, update);
    if (!li || li.isConnected) return;
    const at = ids.indexOf(li.dataset.id), left = new Map([...ul.children].map(x => [x.dataset.id, x]));
    const next = [...ids.slice(at + 1), ...ids.slice(0, at).reverse()].find(x => left.has(x));
    return () => (next ? left.get(next).firstChild : completed.hidden ? todo.firstChild?.firstChild : flip)?.focus({ preventScroll: true });
  }
  refresh = () => {
    paintStatus();
    const l = store.view().lists.get(id);
    if (!l) return go();
    write(title, l.name); note.hidden = !l.archived;
    for (const [e, text] of [[up, l.archived ? 'Archived lists' : 'All lists'], [who, SHARED[l.shared]?.[2] ?? 'See who can see this list']]) write(e, text);
    const items = mine();
    const staying = i => !i.done || settling.has(i.id);
    const leaving = items.filter(i => !staying(i)), show = shown();
    if (!show && leaving.some(i => news.has(i.id))) bar.classList.add('news'); // someone else completed it, out of sight
    const focus = rows(items.filter(staying), leaving);
    write(count, `Completed (${leaving.length})`);
    write(flip, show ? 'Hide' : 'Show');
    flip.setAttribute('aria-label', `${flip.textContent} completed`); flip.setAttribute('aria-expanded', show);
    completed.hidden = !leaving.length; box.hidden = !show;
    allDone.hidden = show || !leaving.length || leaving.length < items.length;
    focus?.();
  };
  refresh();
  if (fresh === id) screen.querySelector('.add input').focus();
  fresh = null;
}

function ask(...parts) { addStep(); dialog.replaceChildren(...parts.filter(Boolean)); dialog.showModal(); }
const close = () => dialog.close();
dialog.addEventListener('click', e => { if (e.target === dialog && [...dialog.querySelectorAll('input, textarea')].every(box => box.value === box.defaultValue)) close(); });
function editBox(heading, value, max, save, ...others) {
  const box = limit(h('textarea', { name: 'text', rows: 2, 'aria-label': heading, enterkeyhint: 'done' }, value), max);
  const f = h('form', { onsubmit: e => { e.preventDefault(); const t = tidy(box.value); close(); if (t && t !== value) save(t); } }, box,
    h('div', { class: 'bar' }, h('button', { class: 'main', type: 'submit' }, 'Save'), h('button', { type: 'button', class: 'link', onclick: close }, 'Cancel'), ...others));
  box.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); f.requestSubmit(); } });
  ask(h('h2', {}, heading), f);
}
function editItem(id) {
  const i = store.view().items.get(id);
  if (!i) return;
  editBox('Edit item', i.text, 500, text => edit([{ type: 'item', target: id, set: { text } }]),
    h('button', { type: 'button', class: 'link danger', onclick: () => { close(); editWithUndo('Removed', [{ type: 'item', target: id, set: { deleted: true } }], { deleted: false }); } }, 'Remove'));
}
/** A menu: each choice with a line that says what it does. @param kind 'goes' leads to another page, 'danger' cannot be undone */
const menu = (heading, ...choices) => ask(h('h2', {}, heading), h('ul', {}, choices.map(([name, about, work, kind = '']) => h('li', {},
  h('button', { class: `open ${kind}`, onclick: () => { close(); work(); } }, h('span', {}, name, h('small', { class: 'soft' }, about)))))),
h('div', { class: 'bar' }, h('button', { class: 'link', onclick: close }, 'Close')));
/** Archived for one is archived for all who see it. */
async function archive(id, archived) {
  const { name } = store.view().lists.get(id), set = archived => edit([{ type: 'list', target: id, set: { archived } }]);
  await set(archived);
  if (archived) goAndSay('#/', `Archived ${name}`, () => set(false)); else say('Brought back from archive', () => set(true));
}
function listMenu(id) {
  const l = store.view().lists.get(id), all = l.shared !== 'me';
  menu(l.name,
    ['Rename list', 'Everyone who sees it gets the new name.', () => editBox('Rename list', l.name, 80, name => edit([{ type: 'list', target: id, set: { name } }]))],
    ['Shared with', SHARED[l.shared]?.[0] ?? 'See who can see this list.', () => open(`#/sharing/${id}`), 'goes'],
    ['Restore removed items', 'Items removed in the last 30 days.', () => open(`#/removed/${id}`), 'goes'],
    l.archived ? ['Bring back from archive', all ? 'Puts it among the lists again, for everyone who sees it.' : 'Puts it among your lists again.', () => archive(id, false)]
      : ['Archive list', all ? 'Puts this list away for everyone who sees it. Nothing is deleted.' : 'Puts this list away. Nothing is deleted.', () => archive(id, true)]);
}
/** Lists kept on this phone from before lists could be private have no `shared` until the server sends them again. */
const SHARED = { me: ['Just me', 'Nobody else sees this list.', 'Only you can see this list'], everyone: ['Everyone', 'Also people who join later.', 'Shared with everyone'], chosen: ['Chosen people', 'Only the people you choose.', 'Shared with chosen people'] };
/** Questions and changes about sharing one list go one at a time, or a slow Save that was left behind could land after a later one and win. */
const sharing = new Map();
const inTurn = (id, work) => { const mine = (sharing.get(id) ?? Promise.resolve()).then(work); sharing.set(id, mine.catch(() => {})); return mine; };
const canInvite = me => me.is_admin || me.can_invite;
/** Who sees a list. Asked and changed on the server, so it needs a connection. */
async function sharingScreen(id) {
  const here = location.hash, { since } = store.meta, rest = h('div', {}, h('p', { class: 'soft' }, 'Loading…'));
  show('Shared with', back(`#/list/${id}`, 'Back to list'), h('h1', {}, 'Shared with'), h('p', {}, store.view().lists.get(id)?.name ?? ''), rest);
  const sync = () => alone(() => store.sync());
  let now;
  try {
    await sync(); // the server has to know a list that was just made here
    now = await inTurn(id, () => api('lists/sharing', { id }));
  } catch (e) {
    if (e.status === 401) return signedOut(since);
    if (location.hash === here) rest.replaceChildren(h('p', { class: 'error', role: 'alert' }, e.message), h('button', { class: 'main', onclick: () => sharingScreen(id) }, 'Try again'));
    return;
  }
  if (location.hash !== here) return;
  const pick = (type, value, checked, ...words) => h('label', { class: 'pick' }, h('input', { type, name: type === 'radio' ? 'with' : 'person', value, checked }), h('span', {}, ...words));
  const others = now.people.filter(p => p.id !== store.meta.me.id);
  const invite = canInvite(store.meta.me) ? h('button', { class: others.length ? 'link' : 'main', onclick: () => open(`#/settings/${id}`) }, 'Invite someone')
    : h('p', { class: 'soft' }, 'Someone missing? Ask the person who runs your family’s InkLists to invite them.');
  /** Sends it, and goes back to the list. Until it is saved, leaving asks first. */
  const saving = async (call, body, done) => {
    try {
      unsavedChoice = 'sent'; addStep();
      if (call) await inTurn(id, () => api(call, { id, ...body }));
    } catch (e) {
      if (e.status === 401) return signedOut(since);
      if (e.status && f.isConnected) unsavedChoice = chosen() !== first; // it said no
      throw e;
    }
    let heard = true; // saved by now, whatever becomes of asking for the news
    try { await sync(); } catch (e) { if (e.status === 401) return signedOut(since); heard = false; }
    if (!f.isConnected) return; // left meanwhile: another page may have a choice of its own
    unsavedChoice = false;
    goAndSay(`#/list/${id}`, done(heard));
  };
  let f, chosen, first;
  const watch = flip => { first = chosen(); f.addEventListener('change', () => { flip?.(); if (unsavedChoice !== 'sent') unsavedChoice = chosen() !== first; if (unsavedChoice) addStep(); }); };
  if (!now.can_change) {
    const add = now.can_add;
    rest.replaceChildren(h('p', { class: 'soft' }, `${now.maker} made this list. ${add ? 'You can add people to it, but not take anyone off.' : 'You can’t change who sees it.'}`),
      h('ul', {}, now.people.map(p => h('li', {}, h('span', { class: 'words' }, p.name)))));
    if (!add) return;
    if (!add.length) return rest.append(h('p', {}, 'Everyone who uses InkLists is on this list.'), invite);
    f = form(async () => {
      const ids = new FormData(f).getAll('person');
      if (!ids.length) throw new Error('Choose at least one person.');
      await saving('lists/add-people', { people: ids }, () => `Added ${add.filter(p => ids.includes(p.id)).map(p => p.name).join(', ')}.`);
    }, 'Add', h('h2', {}, 'Add people'), h('div', { class: 'names', role: 'group', 'aria-label': 'Add people' }, add.map(p => pick('checkbox', p.id, false, p.name))));
    chosen = () => new FormData(f).getAll('person').join();
    watch();
    return rest.append(f, invite);
  }
  const letAdd = pick('checkbox', '', now.others_add, 'They can add people too', h('small', { class: 'soft' }, 'They can’t take anyone off.')), lets = letAdd.firstChild;
  lets.name = 'lets';
  const names = h('div', { class: 'names', role: 'group', 'aria-label': 'People' }, others.map(p => pick('checkbox', p.id, now.shared === 'chosen' && p.sees, p.name)), letAdd);
  f = form(async () => {
    const data = new FormData(f), choice = data.get('with'), people = data.getAll('person');
    if (choice === 'chosen' && !people.length) throw new Error('Choose at least one person, or Just me.');
    // Who sees it goes along only if that was changed: someone else may have added a person since this page was opened.
    // The switch too: it may have been changed on another device.
    const same = who() === whoFirst && choice === 'chosen', flipped = choice === 'chosen' && lets.checked !== now.others_add;
    await saving(same && !flipped ? null : 'lists/share', { ...(same ? {} : { with: choice === 'chosen' ? people : choice }), ...(flipped ? { others_add: lets.checked } : {}) },
      heard => heard ? `Saved. Shared with: ${SHARED[store.view().lists.get(id)?.shared ?? 'me'][0]}` : 'Saved.');
  }, 'Save', h('div', { role: 'radiogroup', 'aria-label': 'Who sees this list' }, Object.entries(SHARED).filter(([value]) => others.length || value !== 'chosen').map(([value, [title, about]]) =>
    pick('radio', value, now.shared === value, title, h('small', { class: 'soft' }, about)))), names);
  const flip = () => { names.hidden = new FormData(f).get('with') !== 'chosen'; };
  const who = () => { const d = new FormData(f), w = d.get('with'); return [w, ...(w === 'chosen' ? d.getAll('person') : [])].join(); }, whoFirst = who();
  chosen = () => who() + (names.hidden ? '' : lets.checked);
  flip(); watch(flip);
  rest.replaceChildren(...(others.length ? [f, invite] : [h('p', {}, 'Nobody else has been invited yet.'), invite, f]));
}
function removedScreen(id) {
  const ul = h('ul'), empty = h('p', { class: 'soft' }, 'Nothing was removed in the last 30 days.');
  show('Removed items', back(`#/list/${id}`, 'Back to list'), h('h1', {}, 'Removed items'), h('p', { class: 'soft' }, 'Kept for 30 days.'), statusLine(), ul, empty);
  refresh = () => {
    paintStatus();
    const rows = [...store.view().items.values()].filter(i => i.list === id && i.deleted && i.deleted_at > Date.now() - 30 * 86400e3).sort((a, b) => b.deleted_at - a.deleted_at);
    empty.hidden = rows.length > 0;
    patch(ul, rows, i => h('li', {}, h('span', { class: 'words' }), h('button', { class: 'link', onclick: async () => { await edit([{ type: 'item', target: i.id, set: { deleted: false } }]); say('Restored'); } }, 'Restore')),
      (li, i) => { write(li.firstChild, i.text); li.lastChild.setAttribute('aria-label', `Restore ${i.text}`); });
  };
  refresh();
}

/** @param from the list whose sharing page led here to invite someone */
async function settingsScreen(from) {
  let { me } = store.meta;
  const error = h('p', { class: 'error', role: 'alert' }), rest = h('div', {}, h('p', { class: 'soft' }, 'Loading…'));
  const { since } = store.meta;
  const act = work => async () => { error.textContent = ''; try { await work(); return true; } catch (e) { if (e.status === 401) return signedOut(since); error.textContent = e.message; error.scrollIntoView({ block: 'nearest' }); } };
  const leave = act(async () => {
    await pump();
    if (!signedIn()) return;
    const left = await alone(async () => {
      await store.load();
      if (store.meta.since !== since) return false; // another window signed in again meanwhile
      if (!await mayDrop(n => `${n} of your changes ${n === 1 ? 'is' : 'are'} not saved in InkLists. Sign out and lose ${n === 1 ? 'it' : 'them'}?`)) return false;
      await api('logout');
      await storage.wipe({}, false);
      return true;
    });
    if (!left) return;
    await store.load(); tabs?.postMessage('changed');
    open('#/'); go();
  });
  const out = h('section', { hidden: true }, h('button', { class: 'link', onclick: leave }, 'Sign out of this device')); // only once the rest is there: it would come up to where Try again was
  show('Settings', from ? back(`#/sharing/${from}`, 'Back to Shared with') : back(), h('h1', {}, 'Settings'), h('p', {}, `Signed in as ${me.name}.`), error, rest, out);
  const share = ({ name, joined }, token) => {
    const url = `${location.origin}/#invite=${token}`;
    ask(h('h2', {}, joined ? `New password link for ${name}` : `Invite for ${name}`), h('p', {}, 'Send this link to them only. It works once, for 7 days.'), h('p', {}, h('code', {}, url)),
      me.is_admin ? null : h('p', {}, 'If you lose it, invite the same username again for a new link. This one then stops working.'),
      joined ? null : h('p', { class: 'soft' }, `${name} will see lists shared with everyone. To share others, open a list and tap the line under its name.`),
      h('div', { class: 'bar' }, h('button', { class: 'main', onclick: async e => {
        if (navigator.share) return navigator.share({ url }).catch(() => {});
        await navigator.clipboard.writeText(url); e.target.textContent = 'Copied';
      } }, navigator.share ? 'Share link' : 'Copy link'), h('button', { class: 'link', onclick: close }, 'Close')));
  };
  let drawn = false, box, last = 0, asking = false, waits = false;
  const draw = act(async () => {
    const here = location.hash, mine = ++last;
    const [{ devices }, { people, mail_failed: failed } = {}, mail] = await Promise.all([api('devices'), me.is_admin ? api('people') : {}, api('email').catch(e => { if (e.status === 401) throw e; return { can_send: false, email: null }; })]).catch(e => {
      if (drawn || e.status === 401) throw e;
      rest.replaceChildren(h('p', { class: 'error', role: 'alert' }, e.message), h('button', { class: 'main', onclick: () => settingsScreen(from) }, 'Try again'));
      return [{}];
    });
    if (!devices || location.hash !== here || mine !== last) return; // a slow answer must not wipe what is typed since
    drawn = true; box = canInvite(me); waits = !!mail.waiting;
    rest.replaceChildren(...(failed ? [h('p', { class: 'error' }, 'InkLists can’t send email.'), h('p', {}, `Last tried ${new Date(failed.at).toLocaleString()}. ${failed.why}. Until it works again, help someone who forgot their password with Manage, New password link. If the mailbox has a new password, run mail-setup on the server again.`)] : []),
      ...(canInvite(me) ? [h('h2', {}, people ? 'People' : 'Invite someone'), people && h('ul', {}, people.map(p => h('li', {}, h('span', { class: 'words' }, p.name, p.joined ? '' : ' (invited)', mail.can_send && p.joined ? h('small', { class: 'soft' }, h('br'), p.has_email ? 'Email added' : 'No email yet') : null),
      p.id === me.id ? null : h('button', { class: 'link', 'aria-label': `Manage ${p.name}`, onclick: () => person(p) }, 'Manage')))),
    addRow('Username for someone new', async name => { if (!await act(async () => { const { person: p } = await api('people/add', { name }); share(p, p.invite); draw(); })()) throw new Error('not invited'); }, 'Invite', 40)].filter(Boolean) : []),
    ...emailPart(mail), h('h2', {}, 'Signed-in devices'), h('ul', {}, devices.map(d => h('li', {}, h('span', { class: 'words' }, me.is_admin ? `${d.person}’s ${d.label}` : d.label,
      h('br'), h('small', { class: 'soft' }, d.this_device ? 'This device' : `Last used ${new Date(d.last_seen_at).toLocaleDateString()}`)),
    d.this_device ? null : h('button', { class: 'link', 'aria-label': `Sign out ${d.person}’s ${d.label}`, onclick: act(async () => {
      if (!confirm(`Sign out ${d.person}’s ${d.label}? To use InkLists there again, they need their username and password.`)) return;
      await api('devices/sign-out', { id: d.id }); draw();
    }) }, 'Sign out')))));
  });
  const emailPart = ({ email, waiting, can_send }) => !can_send && !email ? [] : [h('h2', {}, 'Your email'),
    h('p', {}, email ?? 'Not added yet.', h('br'), h('small', { class: 'soft' }, 'Only for a link when you forget your password.')),
    waiting && can_send ? h('p', {}, `Open the link we sent to ${waiting} to confirm it. It may be in the spam folder.`) : null,
    h('div', { class: 'bar' }, can_send ? h('button', { class: 'link', onclick: () => askEmail(waiting, draw) }, waiting ? 'Send again or change' : email ? 'Change email' : 'Add email') : null,
      email ? h('button', { class: 'link', onclick: act(async () => { if (confirm('Remove your email address? If you forget your password, you then have to ask for a link.')) { await api('email/remove'); draw(); } }) }, 'Remove email') : null)].filter(Boolean);
  const person = p => menu(p.name,
    [p.joined ? 'New password link' : 'New invite link', p.joined ? 'If they forgot it. Using the link signs out their other devices.' : 'The link you sent before stops working.',
      act(async () => share(p, (await api('people/invite', { id: p.id })).invite))],
    ...(p.is_admin ? [] : [[`Can invite other people: ${p.can_invite ? 'Yes' : 'No'}`, p.can_invite ? 'Tap to stop this.' : 'Tap to allow it. They can only add new people, not remove anyone.', act(async () => {
      await api('people/can-invite', { id: p.id, on: !p.can_invite });
      say(p.can_invite ? `${p.name} can no longer invite people.` : `${p.name} can now invite other people, in Settings.`); draw();
    })]]),
    ['Remove from InkLists', 'Signs them out everywhere. Lists they shared stay.', () => {
      if (confirm(`Remove ${p.name}? They are signed out everywhere. Lists they shared stay. Lists only they could see are hidden, and come back if you invite them again under the same username.${p.can_invite ? ' Invites they sent that nobody used yet stop working.' : ''}`)) act(async () => { await api('people/remove', { id: p.id }); draw(); })();
    }, 'danger']);
  recheckMail = () => { if (waits && rest.isConnected && !dialog.open && ![...rest.querySelectorAll('input')].some(i => i.value)) draw(); };
  refresh = () => { // an admin may allow it, or stop it, while this is open
    const now = store.meta.me;
    if (now && drawn && !asking && canInvite(now) !== box) { me = now; asking = true; draw().finally(() => { asking = false; }); } // again next time if it fails
  };
  await draw();
  out.hidden = false;
}

// ---- Start ----
let newer = false;
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { hidePasswords(); return clearTimeout(timer); }
  const typed = [...document.querySelectorAll('input')].some(i => i.value && !i.readOnly);
  if (newer && !dialog.open && !typed) return location.reload(); // an updated app arrived while this was out of sight
  navigator.serviceWorker?.getRegistration().then(r => r?.update()).catch(() => {});
  pump();
  recheckMail(); // the link may have been opened in between
});
addEventListener('pageshow', e => { if (e.persisted) pump(); });
if ('serviceWorker' in navigator) {
  const had = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => { newer = had; });
  navigator.serviceWorker.register('/sw.js').catch(() => {});
}
try {
  await store.load();
  go();
  pump();
} catch {
  show('', h('h1', {}, 'InkLists'), h('p', { class: 'error' }, 'This browser is not letting InkLists save anything. Turn off Private Browsing, then reload.'));
}
