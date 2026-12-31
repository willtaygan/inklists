// A forgotten password: adding an address, the link by email, and what a stranger can learn from asking. No email leaves this computer.
import { readFileSync, existsSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { startServer, admin, call, check, finish, person, pretendMail, runPhp } from './lib.mjs';

const s = await startServer(), mail = await pretendMail(s);
const sql = (q, ...args) => JSON.parse(runPhp(`echo json_encode(InkLists\\Db::all(InkLists\\Db::open(getenv('DB')), getenv('Q'), json_decode(getenv('A'))));`, { DB: s.db, Q: q, A: JSON.stringify(args) }));
const freely = () => sql('DELETE FROM login_attempts'); // as if the hour had passed
const pause = ms => new Promise(r => setTimeout(r, ms));
const tokenIn = l => l.text.match(/\/confirm#([0-9a-f]{48})$/m)[1], linkIn = l => l.text.match(/^http\S+$/m)[0];
try {
  const A = await person(s, 'Ann', true); let B = await person(s, 'Ben');
  const status = async t => { const { email, waiting, can_send } = await call(s, 'email', {}, t); return JSON.stringify([email, waiting, can_send]); };
  const forgot = name => call(s, 'password/forgot', { name });
  const change = (email, password, t = B) => call(s, 'email/change', { email, password }, t);

  // Without a mailbox
  check('without a mailbox it says so, whoever it is', (await forgot('Ben')).error === 'no_email' && (await forgot('Nobody')).message === (await forgot('Ben')).message && await status(B) === '[null,null,false]');
  let said = ''; try { await mail.setUp('wrong'); } catch (e) { said = e.stderr; }
  check('a wrong mailbox password is told, and not saved', /sign-in \(535\)/.test(said) && !said.includes('wrong') && !existsSync(`${s.dir}/mail.json`), said);
  check('a right one is saved, and nothing is sent', /works/.test(await mail.setUp()) && existsSync(`${s.dir}/mail.json`) && mail.letters.length === 0);
  await mail.command(['mail-test', 'ann@home.test']); check('a test email can be sent', (await mail.next(1)).to === 'ann@home.test');

  // Adding an address
  check('your own calls need you to be signed in', (await Promise.all(['email', 'email/change', 'email/remove'].map(p => call(s, p, { email: 'x@home.test', password: 'x' })))).every(r => r.status === 401));
  check('an address needs the current password', (await change('ben@home.test', 'guess')).error === 'wrong_password' && mail.letters.length === 1);
  for (const bad of ['ben', 'ben@home.test\r\nBcc: eve@home.test', '"a>b"@home.test', `${'x'.repeat(250)}@home.test`]) check(`${JSON.stringify(bad.slice(0, 40))} is no address`, (await change(bad, 'Ben-password')).error === 'bad_email');
  freely();
  check('with it a link is sent there', (await change(' ben@home.test ', 'Ben-password')).ok && (await mail.next(2)).to === 'ben@home.test' && await status(B) === '["ben@home.test",null,true]' === false && await status(B) === '[null,"ben@home.test",true]', await status(B));
  await forgot('Ben'); await pause(300);
  check('an address that is not confirmed gets no link', mail.letters.length === 2);
  const first = tokenIn(mail.letters[1]), confirm = t => call(s, 'email/confirm', { token: t });
  check('its link goes to this site, and is not kept as it is', linkIn(mail.letters[1]) === `${s.url}/confirm#${first}` && !JSON.stringify(sql('SELECT * FROM email_checks')).includes(first));
  check('a made-up link is refused', (await confirm('0'.repeat(48))).error === 'link_expired');
  check('a link for an address is none for a password', (await call(s, 'invite/check', { invite: first })).status === 410);
  const thanks = await confirm(first); check('the right one confirms the address, without signing in', thanks.email === 'ben@home.test' && thanks.name === 'Ben' && !thanks.token && await status(B) === '["ben@home.test",null,true]', thanks);
  check('and works once', (await confirm(first)).error === 'link_expired');
  await change('ben2@home.test', 'Ben-password'); const second = tokenIn(await mail.next(3)); sql('UPDATE email_checks SET expires_at = ?', Date.now() - 1);
  check('it ends after its day, and the address from before stays', (await confirm(second)).error === 'link_expired' && await status(B) === '["ben@home.test",null,true]', await status(B));
  freely(); const h1 = mail.letters.length; await change('ben2@home.test', 'Ben-password'); await change('ben4@home.test', 'Ben-password'); const [older, newer] = [tokenIn(await mail.next(h1 + 1)), tokenIn(await mail.next(h1 + 2))];
  check('only the newest link works', (await confirm(older)).error === 'link_expired' && (await confirm(newer)).email === 'ben4@home.test');
  freely(); const h2 = mail.letters.length; await change('ben2@home.test', 'Ben-password'); await call(s, 'email/remove', {}, B); check('taking the address away ends a waiting link too', (await confirm(tokenIn(await mail.next(h2 + 1)))).error === 'link_expired' && await status(B) === '[null,null,true]');
  freely(); const hx = mail.letters.length; await change('eve@home.test', 'Ben-password'); const eves = tokenIn(await mail.next(hx + 1)), ben = (await call(s, 'people', {}, A)).people.find(p => p.name === 'Ben').id;
  B = (await call(s, 'invite/accept', { invite: (await call(s, 'people/invite', { id: ben }, A)).invite, password: 'Ben-password', kind: 'app', device: 'Ben phone' })).token;
  check('a new password ends an address change that was waiting', (await confirm(eves)).error === 'link_expired' && await status(B) === '[null,null,true]');
  freely(); const h0 = mail.letters.length; await change('ben@home.test', 'Ben-password'); await confirm(tokenIn(await mail.next(h0 + 1)));
  const people = (await call(s, 'people', {}, A)).people;
  check('an admin sees who has an address, but not which', people.find(p => p.name === 'Ben').has_email === true && people.find(p => p.name === 'Ann').has_email === false && !JSON.stringify(people).includes('home.test'));
  mail.refuse = 'RCPT'; freely();
  const no = await change('gone@home.test', 'Ben-password');
  check('an address the mail server refuses is told at once', no.error === 'not_sent' && (await call(s, 'email', {}, B)).waiting === null, no); mail.refuse = null;
  const failed = async () => (await call(s, 'people', {}, A)).mail_failed;
  check('which is no fault of the mailbox, so admins hear nothing', await failed() === null);
  mail.refuse = 'MAIL'; freely(); await change('ben2@home.test', 'Ben-password'); const told = await failed(); mail.refuse = null;
  check('a mailbox that refuses to send is told to admins, without the address', /sender \(550\)/.test(told?.why) && Math.abs(told.at - Date.now()) < 5000 && !JSON.stringify(told).includes('home.test'), told);
  freely(); const had = mail.letters.length; mail.hangUp = true; const cut = await change('ben3@home.test', 'Ben-password'); mail.hangUp = false;
  check('no answer after the whole email was handed over: its link still works', cut.ok && (await confirm(tokenIn(await mail.next(had + 1)))).email === 'ben3@home.test', cut);
  freely(); const h3 = mail.letters.length; await change('ben@home.test', 'Ben-password'); await confirm(tokenIn(await mail.next(h3 + 1))); mail.letters.length = 0; freely();
  await mail.setUp(); check('until it works again', await failed() === null);
  check('the log does not hold the address', /inklists mail: .*receiver \(550\)/.test(s.log()) && !s.log().includes('home.test'), s.log().match(/.*mail.*/g));

  // The link
  freely(); mail.letters.length = 0;
  await forgot('ben'); const letter = await mail.next(1), link = linkIn(letter), token = link.split('#invite=')[1];
  check('the email has the agreed words', letter.text.replaceAll('\r', '') === `Hello Ben,\n\nSomeone asked to reset your InkLists password. To choose a new one, open this link. It works once, for 1 hour:\n\n${link}\n\nThis signs out your other devices.\n\nIf you did not ask for this, ignore this email. Your password stays the same.\n`, letter.text);
  check('and says who it is from and to', /^From: InkLists <lists@home.test>$/m.test(letter.head) && /^To: <ben@home.test>$/m.test(letter.head) && /^Subject: Reset your InkLists password$/m.test(letter.head));
  check('the secret comes after a #, where no log or referrer sees it', link === `${s.url}/#invite=${token}` && /^[0-9a-f]{48}$/.test(token));
  const [row] = sql('SELECT * FROM invites WHERE emailed_at IS NOT NULL');
  check('only its hash is kept, for an hour', row.token_hash === createHash('sha256').update(token).digest('hex') && row.expires_at - row.emailed_at === 3600000);
  check('asking alone changes nothing', (await call(s, 'sync', {}, B)).ok && (await call(s, 'login', { name: 'Ben', password: 'Ben-password', kind: 'app', device: 'B2' })).ok);
  check('the link says whose it is, and that it is for a new password', JSON.stringify([(await call(s, 'invite/check', { invite: token })).name, (await call(s, 'invite/check', { invite: token })).reset]) === '["Ben",true]');
  await forgot('Ben'); const later = linkIn(await mail.next(2)).split('#invite=')[1];
  const fromAdmin = (await call(s, 'people/invite', { id: people.find(p => p.name === 'Ben').id }, A)).invite;
  check('a link from an admin still works, and ends the emailed ones', (await call(s, 'invite/check', { invite: fromAdmin })).ok && (await call(s, 'invite/check', { invite: later })).status === 410);
  await forgot('Ben'); const [last] = [linkIn(await mail.next(3)).split('#invite=')[1]];
  check('and asking by email does not end that of the admin', (await call(s, 'invite/check', { invite: fromAdmin })).ok);
  await forgot('Ben'); await pause(300); check('one person gets three emails an hour at most', mail.letters.length === 3);
  const reset = await call(s, 'invite/accept', { invite: last, password: 'Ben-new-password', kind: 'app', device: 'B3' });
  check('it sets the password and signs in', reset.ok && (await call(s, 'sync', {}, reset.token)).ok && (await call(s, 'login', { name: 'Ben', password: 'Ben-password', device: 'x' })).status === 401);
  check('the other devices are signed out', (await call(s, 'sync', {}, B)).status === 401);
  check('it works once, and older links stop too', (await call(s, 'invite/accept', { invite: last, password: 'Eve-was-here', device: 'x' })).status === 410 && (await call(s, 'invite/check', { invite: fromAdmin })).status === 410);
  const C = reset.token, send = async () => { freely(); const n = mail.letters.length; await forgot('Ben'); return linkIn(await mail.next(n + 1)).split('#invite=')[1]; };
  const old = await send(); sql('UPDATE invites SET expires_at = ? WHERE emailed_at IS NOT NULL AND used_at IS NULL', Date.now() - 1);
  check('it ends after its hour', (await call(s, 'invite/check', { invite: old })).status === 410);
  const before = await send(); await call(s, 'email/remove', {}, C);
  check('taking the address away ends links sent there', (await call(s, 'invite/check', { invite: before })).status === 410 && await status(C) === '[null,null,true]');

  // What a stranger learns
  const give = email => sql('UPDATE people SET email = ? WHERE name = ?', email, 'Ben'); give('ben@home.test');
  freely(); mail.wait = 1500; admin(s.db, 'add-person', 'Not Joined'); sql('UPDATE people SET email = ? WHERE name = ?', 'nj@home.test', 'Not Joined');
  const sent = mail.letters.length, asked = {};
  for (const name of ['Ben', 'Ann', 'Nobody', 'Not Joined', 'Ben']) { const t = performance.now(), r = await forgot(name); (asked[name] ??= []).push([Math.round(performance.now() - t), r.status, JSON.stringify({ ...r, headers: undefined }), [...r.headers.keys()].join()]); await fetch(s.url).catch(() => {}); }
  const all = Object.values(asked).flat();
  check('the answer is the same with an address, without one, and for nobody', all.every(a => a.slice(1).join() === all[0].slice(1).join()), asked);
  check('and as fast, though the mail server takes 1.5 seconds', all.every(a => a[0] < 1000), asked);
  await mail.next(sent + 2); mail.wait = 0; check('only the one with an address got email', mail.letters.length === sent + 2 && mail.letters.slice(sent).every(l => l.to === 'ben@home.test'));
  freely(); const codes = []; for (let i = 0; i < 12; i++) codes.push((await forgot(`Nobody ${i}`)).status);
  check('ten times in 15 minutes from one address, also for nobody', codes.join() === [...Array(10).fill(200), 429, 429].join(), codes);
  check('which does not stop anyone signing in', (await call(s, 'login', { name: 'Ann', password: 'Ann-password', kind: 'app', device: 'x' })).ok);
  freely(); mail.refuse = 'RCPT'; const quiet = await forgot('Ben'); await pause(400); mail.refuse = null;
  check('nor does anyone learn that the email could not be sent', quiet.ok && Object.keys(quiet).join() === 'status,headers,ok');

  // Copies
  for (const d of ['private', 'offsite']) mkdirSync(`${s.dir}/${d}`);
  freely(); await call(s, 'email/change', { email: 'waiting@home.test', password: 'Ben-new-password' }, C);
  admin(s.db, 'nightly', `${s.dir}/private`, `${s.dir}/offsite`);
  const copy = readFileSync(`${s.dir}/offsite/inklists-offsite.sqlite`);
  check('the copy that leaves the server holds no address', !copy.includes('home.test') && copy.includes('email_checks'));
  admin(s.db, 'copy', `${s.dir}/full.sqlite`); check('the private one does (so that check can fail)', readFileSync(`${s.dir}/full.sqlite`).includes('ben@home.test'));
  const db2 = `${s.dir}/back.sqlite`; admin(db2, 'restore', `${s.dir}/full.sqlite`);
  check('a restored one keeps addresses, but no codes or links', runPhp(`$p = InkLists\\Db::open(getenv('DB')); echo json_encode([InkLists\\Db::row($p, 'SELECT count(email) n FROM people')['n'], InkLists\\Db::row($p, 'SELECT count(*) n FROM email_checks')['n'], InkLists\\Db::row($p, 'SELECT count(*) n FROM invites')['n']]);`, { DB: db2 }) === '[2,0,0]');
  await call(s, 'people/remove', { id: people.find(p => p.name === 'Ben').id }, A);
  check('removing someone takes their address', sql("SELECT count(*) n FROM people WHERE email = 'ben@home.test'")[0].n === 0 && sql('SELECT count(*) n FROM email_checks')[0].n === 0);
  const anew = (await call(s, 'people/add', { name: 'Ben' }, A)).person.invite; await call(s, 'invite/accept', { invite: anew, password: 'Ben-again-pass', kind: 'app', device: 'x' }); freely(); const m = mail.letters.length; await forgot('Ben'); await pause(300);
  check('and it does not come back with them', mail.letters.length === m);

  check('no secret is in the log', !/invite=|home\.test|mailbox-secret|[0-9a-f]{48}/.test(s.log()));
  check('the server logged no errors', !/inklists:|Fatal|Warning|Deprecated/.test(s.log()), s.log().match(/.*(inklists:|Fatal|Warning|Deprecated).*/g));
} finally { mail.stop(); await s.stop(); }
finish('email');
