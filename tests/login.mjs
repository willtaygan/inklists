// Logins, invites, devices, the people page, and copies/restores.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { startServer, admin, call, check, finish, inviteOf, id, runPhp, root } from './lib.mjs';

const s = await startServer();
try {
  const link = admin(s.db, 'add-person', 'Alex', '--admin');
  check('the invite is a link to the site', /^Alex: http:\/\/localhost\/#invite=[0-9a-f]{48}$/.test(link), link);
  const invite = inviteOf(link);
  check('an invite shows whose it is', (await call(s, 'invite/check', { invite })).name === 'Alex');
  check('a short password is refused', (await call(s, 'invite/accept', { invite, password: 'short', device: 'x' })).error === 'bad_password');
  const web = await call(s, 'invite/accept', { invite, password: 'correct horse', device: 'iPhone' });
  const cookie = web.headers.get('set-cookie');
  check('a browser gets a cookie scripts cannot read, and no token in the reply', /HttpOnly/i.test(cookie) && /SameSite=Strict/i.test(cookie) && web.token === undefined, cookie);
  check('an invite works once', (await call(s, 'invite/accept', { invite, password: 'correct horse', device: 'x' })).status === 410);

  const jar = { Cookie: cookie.split(';')[0] };
  check('the cookie signs you in', (await call(s, 'sync', {}, null, jar)).me?.name === 'Alex');
  check('no login, no lists', (await call(s, 'sync')).status === 401);
  check('a made-up token is refused', (await call(s, 'sync', {}, 'a'.repeat(64))).status === 401);
  check('another website is refused', (await call(s, 'sync', {}, null, { ...jar, Origin: 'https://evil.example' })).status === 403);
  check('a plain web form is refused', (await call(s, 'sync', '{}', null, { ...jar, 'Content-Type': 'text/plain' })).status === 415);
  check('broken JSON is refused', (await call(s, 'sync', '{', null, jar)).status === 400);
  check('a huge request is refused', (await call(s, 'sync', JSON.stringify({ x: 'y'.repeat(1100000) }), null, jar)).status === 413);
  for (const p of ['/../src/Db.php', '/static/app.js', '/index.php', '/.git/config', '/migrations/001_core.sql'])
    check(`${p} is not served`, (await fetch(s.url + p, { method: 'POST' })).status === 404);

  for (const name of ['ALEX', 'alex', ' Alex ']) {
    const r = await call(s, 'login', { name, password: 'correct horse', kind: 'app', device: 'x' });
    check(`capitals and spaces around a name do not matter: "${name}"`, r.ok && (await call(s, 'logout', {}, r.token)).ok);
  }
  admin(s.db, 'add-person', 'Not Joined');
  const replies = await Promise.all([['Alex', 'wrong'], ['Nobody', 'wrong'], ['Not Joined', 'wrong']].map(([name, password]) => call(s, 'login', { name, password, device: 'x' })));
  check('a wrong login says the same for a wrong password, no such name, and no password yet', replies.every(r => r.status === 401 && r.message === replies[0].message) && /Check/.test(replies[0].message), replies.map(r => r.message));
  const app = await call(s, 'login', { name: ' aLEX ', password: 'correct horse', kind: 'app', device: 'E-ink' });
  check('an app gets a token instead of a cookie', /^[0-9a-f]{64}$/.test(app.token) && !app.headers.get('set-cookie'));
  const W = app.token;
  check('devices are listed', (await call(s, 'devices', {}, W)).devices.map(d => d.label).join() === 'iPhone,E-ink');

  const kid = await call(s, 'people/add', { name: 'Robin' }, W);
  check('the admin can invite', kid.ok && kid.person.invite.length === 48);
  check('a name can be used once', (await call(s, 'people/add', { name: 'ROBIN' }, W)).status === 409);
  const R = (await call(s, 'invite/accept', { invite: kid.person.invite, password: 'robin-password', kind: 'app', device: 'R1' })).token;
  for (const [p, b] of [['people', {}], ['people/add', { name: 'Eve' }], ['people/invite', { id: kid.person.id }], ['people/remove', { id: kid.person.id }]])
    check(`${p} is for the admin only`, (await call(s, p, b, R)).status === 403);

  // The admin lets Robin invite new people, and nothing more.
  const allow = (who, on, token = W) => call(s, 'people/can-invite', { id: who, on }, token);
  const alexId = app.person.id, canInvite = async token => (await call(s, 'sync', {}, token)).me.can_invite;
  check('nobody but an admin can invite until an admin says so', await canInvite(W) === true && await canInvite(R) === false && kid.person.can_invite === undefined);
  check('nobody can let themselves invite', (await allow(kid.person.id, true, R)).status === 403 && await canInvite(R) === false);
  check('on or off has to be said', (await allow(kid.person.id, 'yes')).status === 422 && (await allow('p_nobody', true)).status === 404);
  check('the admin allows it', (await allow(kid.person.id, true)).ok && await canInvite(R) === true && (await call(s, 'people', {}, W)).people.find(p => p.name === 'Robin').can_invite === true);
  const eve = await call(s, 'people/add', { name: 'Eve', admin: true, is_admin: true, can_invite: true }, R);
  check('then Robin can invite someone new', eve.ok && eve.person.invite.length === 48);
  const E = await call(s, 'invite/accept', { invite: eve.person.invite, password: 'eve-password', kind: 'app', device: 'E1' });
  check('who is no admin and cannot invite', E.person.is_admin === false && E.person.can_invite === false && (await call(s, 'people/add', { name: 'Fay' }, E.token)).status === 403);
  check('Robin cannot use a name that is taken', (await call(s, 'people/add', { name: 'eve' }, R)).error === 'name_taken');
  for (const [p, b] of [['people', {}], ['people/invite', { id: eve.person.id }], ['people/invite', { id: alexId }], ['people/remove', { id: eve.person.id }], ['people/can-invite', { id: eve.person.id, on: true }]])
    check(`${p} stays for the admin only`, (await call(s, p, b, R)).error === 'admin_only');
  check('and Robin sees and signs out only their own devices', (await call(s, 'devices', {}, R)).devices.every(d => d.person === 'Robin')
    && (await call(s, 'devices/sign-out', { id: (await call(s, 'devices', {}, W)).devices.find(d => d.person === 'Eve').id }, R)).status === 404);
  // A lost link: whoever made it can get a new one until that person has joined, and nobody else can.
  const add = (name, token) => call(s, 'people/add', { name }, token), works = async invite => (await call(s, 'invite/check', { invite })).ok === true;
  const hal = await add('Hal', R), hal2 = await add('hal', R);
  check('Robin gets a new link for someone they invited, and the earlier one stops', hal2.ok && hal2.person.id === hal.person.id && hal2.person.name === 'Hal' && !await works(hal.person.invite) && await works(hal2.person.invite), hal2);
  const ivy = await add('Ivy', W);
  check('but not for someone the admin invited', (await add('Ivy', R)).error === 'name_taken' && await works(ivy.person.invite));
  const hal3 = await call(s, 'people/invite', { id: hal.person.id }, W);
  check('nor once the admin made the link', (await add('Hal', R)).error === 'name_taken' && await works(hal3.invite));
  check('nor for someone who has joined', (await add('Eve', R)).error === 'name_taken');
  // The same questions are asked again in the moment the link is made: someone may have joined, or been removed, since the first time.
  const late = (who, by) => runPhp(`try { (new InkLists\\Auth(InkLists\\Db::open(getenv('DB'))))->invite(getenv('WHO'), ['id' => getenv('BY'), 'is_admin' => false, 'can_invite' => true]); echo 'made'; } catch (InkLists\\HttpError $e) { echo $e->error; }`, { DB: s.db, WHO: who, BY: by });
  const lou = await add('Lou', R); check('a link can be made until someone joins', late(lou.person.id, kid.person.id) === 'made');
  await call(s, 'invite/accept', { invite: (await add('Lou', R)).person.invite, password: 'lou-password', kind: 'app', device: 'L1' });
  check('not once they joined a moment ago', late(lou.person.id, kid.person.id) === 'name_taken');
  await call(s, 'people/remove', { id: lou.person.id }, W);
  check('nor by someone who was removed a moment ago', late(hal.person.id, lou.person.id) === 'admin_only');
  {
    const names = async () => (await call(s, 'people', {}, W)).people.map(p => p.name);
    const lateAdd = runPhp(`try { (new InkLists\\Auth(InkLists\\Db::open(getenv('DB'))))->addPerson('Nolink', by: ['id' => getenv('BY'), 'is_admin' => false, 'can_invite' => true]); echo 'made'; } catch (InkLists\\HttpError $e) { echo $e->error; }`, { DB: s.db, BY: lou.person.id });
    check('and no name is left behind without a link', lateAdd === 'admin_only' && !(await names()).includes('Nolink'), lateAdd);
    const old = await add('Olga', R);
    runPhp(`$p = InkLists\\Db::open(getenv('DB')); InkLists\\Db::run($p, 'UPDATE invites SET expires_at = 1 WHERE person_id = ?', [getenv('WHO')]); (new InkLists\\Sync($p))->purge();`, { DB: s.db, WHO: old.person.id }); // the nightly clean-up, long after
    check('an invite that expired long ago does not work', !await works(old.person.invite));
    const fresh = await add('Olga', R); check('but whoever sent it can still send a new one', fresh.ok && fresh.person.id === old.person.id && await works(fresh.person.invite), fresh);
    await call(s, 'people/remove', { id: old.person.id }, W);
  }
  const jo = await add('Jo', W); await allow(jo.person.id, true);
  const J = (await call(s, 'invite/accept', { invite: jo.person.invite, password: 'jo-password', kind: 'app', device: 'J1' })).token;
  const spare = await add('Spare', J), joined = await add('Kim', J), K = (await call(s, 'invite/accept', { invite: joined.person.invite, password: 'kim-password', kind: 'app', device: 'K1' })).token;
  await call(s, 'people/remove', { id: jo.person.id }, W);
  check('removing someone stops the links they made that nobody used', !await works(spare.person.invite) && await works(ivy.person.invite) && (await call(s, 'sync', {}, K)).ok, spare);
  for (const p of [hal, ivy, spare, joined]) await call(s, 'people/remove', { id: p.person.id }, W);

  await allow(eve.person.id, true); await call(s, 'people/remove', { id: eve.person.id }, W);
  const turnedAway = await call(s, 'people/add', { name: ' EVE ' }, R);
  check('someone who was removed is not brought back by Robin', turnedAway.status === 409 && turnedAway.error === 'was_removed' && !(await call(s, 'people', {}, W)).people.some(p => p.name.toLowerCase() === 'eve'), turnedAway);
  const eve2 = await call(s, 'people/add', { name: 'Eve' }, W);
  check('but by the admin, and then without the permission', eve2.person.id === eve.person.id && (await call(s, 'people', {}, W)).people.find(p => p.name === 'Eve').can_invite === false);
  await call(s, 'people/remove', { id: eve.person.id }, W);
  check('the admin takes it back: it ends at once', (await allow(kid.person.id, false)).ok && await canInvite(R) === false && (await call(s, 'people/add', { name: 'Gus' }, R)).status === 403);

  const adminDevice = (await call(s, 'devices', {}, W)).devices.find(d => d.label === 'E-ink');
  check('others see only their own devices', (await call(s, 'devices', {}, R)).devices.every(d => d.person === 'Robin'));
  check('and cannot sign out yours', (await call(s, 'devices/sign-out', { id: adminDevice.id }, R)).status === 404);

  const robinDevice = (await call(s, 'devices', {}, W)).devices.find(d => d.person === 'Robin');
  await call(s, 'devices/sign-out', { id: robinDevice.id }, W);
  check('a lost phone is signed out at once', (await call(s, 'sync', {}, R)).status === 401);
  const R2 = (await call(s, 'login', { name: 'Robin', password: 'robin-password', kind: 'app', device: 'R2' })).token;
  const again = (await call(s, 'people/invite', { id: kid.person.id }, W)).invite;
  check('a new invite does not sign anyone out yet', (await call(s, 'sync', {}, R2)).ok);
  await call(s, 'invite/accept', { invite: again, password: 'robin-new-pass', kind: 'app', device: 'R3' });
  check('a new password signs out the old devices', (await call(s, 'sync', {}, R2)).status === 401);
  check('and the old password stops working', (await call(s, 'login', { name: 'Robin', password: 'robin-password', device: 'x' })).status === 401);

  // Straight into the login code, to try other addresses. Prints how many tries were let through before 'too many'.
  const tries = (name, addresses, password = 'guess') => JSON.parse(runPhp(`$a = new InkLists\\Auth(InkLists\\Db::open(getenv('INKLISTS_DB'))); $n = 0; $in = 0;
    foreach (${addresses} as $ip) { try { $a->login('${name}', '${password}', 'app', 'x', $ip); $in++; } catch (InkLists\\HttpError $e) { if ($e->status === 429) break; } $n++; }
    echo json_encode([$n, $in]);`, { INKLISTS_DB: s.db }));
  check('one address gets 30 tries', tries('Robin', "array_fill(0, 40, '198.51.100.1')")[0] === 30);
  check('and that does not lock Robin out elsewhere', tries('Robin', "['198.51.100.2']", 'robin-new-pass')[1] === 1);
  check('one home connection counts as one address', tries('nobody', "array_map(fn($i) => sprintf('2001:db8:1:1::%x', $i), range(1, 40))")[0] === 30);
  check('its neighbour is not counted', tries('nobody', "['2001:db8:1:2::1']")[0] === 1);
  check('IPv4 addresses written the IPv6 way are counted one by one', tries('nobody', "array_map(fn($i) => '::ffff:192.0.2.' . $i, range(1, 40))")[0] === 40);
  check('an address in an odd form is no crash', tries('nobody', "['', 'fe80::1%eth0']")[0] === 2);
  check('a name gets 100 tries from everywhere together', tries('Robin', "array_map(fn($i) => '203.0.113.' . $i, range(1, 120))")[0] === 100);
  const slow = name => Number(runPhp(`$a = new InkLists\\Auth(InkLists\\Db::open(getenv('INKLISTS_DB'))); $t = hrtime(true);
    foreach (range(1, 5) as $i) { try { $a->login('${name}', str_repeat('x', 201), 'app', 'x', '192.0.2.' . $i); } catch (InkLists\\HttpError) {} } echo intdiv(hrtime(true) - $t, 1000);`, { INKLISTS_DB: s.db }));
  const known = slow('Alex'), unknown = slow('nobody');
  check('a very long password does not show which names exist', known > unknown / 3 && unknown > known / 3, [known, unknown]);
  check('without signing anyone else out', (await call(s, 'sync', {}, W)).ok);
  check('you cannot remove yourself', (await call(s, 'people/remove', { id: app.person.id }, W)).status === 422);

  // Copies and restore
  const L = id();
  await call(s, 'sync', { now: Date.now(), ops: [{ id: id(), type: 'list', target: L, create: true, set: { name: 'Camping' }, made_at: Date.now(), base: 0 },
    { id: id(), type: 'item', target: id(), list: L, create: true, set: { text: 'Tent pegs' }, made_at: Date.now(), base: 0 }] }, W);
  const [priv, off] = [`${s.dir}/private`, `${s.dir}/offsite`]; mkdirSync(priv); mkdirSync(off);
  for (let d = 1; d <= 20; d++) writeFileSync(`${priv}/inklists-2020-01-${String(d).padStart(2, '0')}.sqlite`, 'old');
  const night = JSON.parse(admin(s.db, 'nightly', priv, off));
  check('14 private copies are kept', night.kept === 14 && !existsSync(`${priv}/inklists-2020-01-07.sqlite`) && existsSync(`${priv}/inklists-2020-01-08.sqlite`));
  const copy = readFileSync(`${off}/inklists-offsite.sqlite`), man = JSON.parse(readFileSync(`${off}/inklists-offsite.json`));
  check('the copy matches its description', man.sha256 === createHash('sha256').update(copy).digest('hex') && man.counts.items === 1);
  check('the off-server copy holds no passwords or logins', !copy.includes('$argon2id$') && !copy.includes(createHash('sha256').update(W).digest('hex')));
  check('and the private one does (so that check can fail)', readFileSync(`${priv}/${night.full.file}`).includes('$argon2id$'));

  const db2 = `${s.dir}/restored.sqlite`;
  admin(db2, 'restore', `${off}/inklists-offsite.sqlite`);
  let refused = false; try { admin(db2, 'restore', `${off}/inklists-offsite.sqlite`); } catch { refused = true; }
  check('restore never overwrites a database', refused);
  // A copy that cannot be used says so, and does not stand in the way of a good one.
  const db4 = `${s.dir}/tried.sqlite`, newer = `${s.dir}/newer.sqlite`; writeFileSync(`${s.dir}/no-copy.sqlite`, 'not a database at all');
  admin(newer, 'restore', `${off}/inklists-offsite.sqlite`); runPhp(`(new SQLite3(getenv('F')))->exec("INSERT INTO schema_meta VALUES (99, 'x')");`, { F: newer });
  for (const bad of [`${s.dir}/no-copy.sqlite`, newer]) {
    let said = ''; try { admin(db4, 'restore', bad); } catch (e) { said = e.stderr; }
    check('a copy that cannot be used is refused in words', /This copy cannot be used/.test(said) && !existsSync(db4), said);
  }
  check('and then a good one can be restored', admin(db4, 'restore', `${off}/inklists-offsite.sqlite`).includes('"items":1'));
  check('a restored copy needs a new invite', admin(db2, 'people').includes('"joined":0'));
  check('and gives one', admin(db2, 'invite', 'alex').includes('#invite='));
  const db3 = `${s.dir}/restored-full.sqlite`;
  await call(s, 'people/invite', { id: kid.person.id }, W); admin(s.db, 'copy', `${priv}/now.sqlite`);
  admin(db3, 'restore', `${priv}/now.sqlite`);
  const left = JSON.parse(runPhp(`$p = InkLists\\Db::open(getenv('INKLISTS_DB')); echo json_encode([InkLists\\Db::row($p, 'SELECT count(*) n FROM devices')['n'], InkLists\\Db::row($p, 'SELECT count(*) n FROM invites')['n'], InkLists\\Db::row($p, 'SELECT count(password_hash) n FROM people')['n']]);`, { INKLISTS_DB: db3 }));
  check('restoring a full copy signs out every phone but keeps passwords', left.join() === '0,0,2', left);
  const opened = runPhp(`$f = getenv('INKLISTS_DB'); try { (fn() => self::connect($f))->bindTo(null, InkLists\\Db::class)(); } catch (PDOException) { echo 'refused '; } echo json_encode(file_exists($f));`, { INKLISTS_DB: `${s.dir}/not-there.sqlite` });
  check('opening lists that were just moved away does not start empty ones', opened === 'refused false', opened);
  admin(s.db, 'add-person', 'Mary  Ann'); check('a name typed the way it is shown is found', admin(s.db, 'invite', 'Mary  Ann').includes('#invite='));
  check('migrating again changes nothing', admin(s.db, 'migrate') === '{"from":4,"to":4}');

  // Lists from release 0.9, which had only the first migration.
  const old = `${s.dir}/old.sqlite`;
  runPhp(`$p = new PDO('sqlite:' . getenv('DB')); $p->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION); $sql = str_replace("\r\n", "\n", file_get_contents(getenv('SQL')));
    $p->exec('CREATE TABLE schema_meta (version INTEGER PRIMARY KEY, checksum TEXT NOT NULL) STRICT'); $p->exec($sql);
    $p->exec("INSERT INTO schema_meta VALUES (1, '" . hash('sha256', $sql) . "'); INSERT INTO people VALUES ('p_a', 'Ann', 'ann', NULL, 1, 1, 1), ('p_b', 'Ben', 'ben', NULL, 0, 1, 2); PRAGMA user_version = 1");`, { DB: old, SQL: `${root}/migrations/001_core.sql` });
  check('lists from before are upgraded', admin(old, 'migrate') === '{"from":1,"to":4}');
  check('with everyone kept, and nobody allowed to invite yet', runPhp(`echo json_encode(InkLists\\Db::all(InkLists\\Db::open(getenv('DB')), 'SELECT name, is_admin, can_invite FROM people ORDER BY id'));`, { DB: old }) === '[{"name":"Ann","is_admin":1,"can_invite":0},{"name":"Ben","is_admin":0,"can_invite":0}]');
  await call(s, 'logout', {}, W);
  check('signing out works', (await call(s, 'sync', {}, W)).status === 401);
  // Phones type a curly apostrophe, computers a straight one. The second name is stored the way older releases did.
  for (const [added, typed] of [['O’Brien', "o'brien"], ["D'Arcy", 'D’Arcy']]) {
    await call(s, 'invite/accept', { invite: inviteOf(admin(s.db, 'add-person', added)), password: 'apostrophe', kind: 'app', device: 'x' });
    check(`${added} can sign in as ${typed}`, (await call(s, 'login', { name: typed, password: 'apostrophe', kind: 'app', device: 'x' })).ok);
    let twice; try { twice = admin(s.db, 'add-person', typed); } catch { twice = ''; }
    check(`and ${typed} is not a second person`, !/invite=/.test(twice));
  }
  runPhp(`$p = InkLists\\Db::open(getenv('INKLISTS_DB')); $p->exec("UPDATE people SET name_key = 'o’brien' WHERE name = 'O’Brien'");`, { INKLISTS_DB: s.db });
  check('a curly apostrophe saved by an older release still matches', (await call(s, 'login', { name: "O'Brien", password: 'apostrophe', kind: 'app', device: 'x' })).ok);
  check('the server logged no errors', !/inklists:|Fatal|Warning|Deprecated/.test(s.log()), s.log().match(/.*(inklists:|Fatal|Warning|Deprecated).*/g));
} finally { await s.stop(); }
finish('login');
