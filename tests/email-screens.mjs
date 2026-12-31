// Adding an address and getting back in by email, in Safari's engine at iPhone size. No email leaves this computer.
import { mkdirSync } from 'node:fs';
import { webkit } from 'playwright';
import { startServer, call, check, finish, person, pretendMail, runPhp, unhurried } from './lib.mjs';

const s = await startServer(), mail = await pretendMail(s);
const freely = () => runPhp(`InkLists\\Db::open(getenv('DB'))->exec('DELETE FROM login_attempts');`, { DB: s.db }); // as if the hour had passed
const linkIn = l => l.text.match(/^http\S+$/m)[0];
let browser;
try {
  // The screens, on an iPhone
  browser = unhurried(await webkit.launch());
  const page = async () => { const c = await browser.newContext({ baseURL: s.url, serviceWorkers: 'block', viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }), p = await c.newPage(); p.setDefaultTimeout(9000); p.on('dialog', d => d.accept()); return p; };
  // The button that sends is where "Forgot password?" was, and the app takes a second tap there within half a second for a double tap. A test types faster than that.
  const forgot = async p => { await press(p, 'Forgot password?'); await p.waitForTimeout(600); };
  const press = (p, name) => p.getByRole('button', { name, exact: true }).click(), job = async (name, work) => { try { await work(); check(name, true); } catch (e) { check(name, false, e.message.slice(0, 600)); } };
  const must = (ok, why) => { if (!ok) throw new Error(why); };
  await mail.setUp(); const ann = await person(s, 'Ann', true); await person(s, 'Cat'); mkdirSync('test-results', { recursive: true });
  const p = await page(); await p.goto('/');
  // The link is opened somewhere else than where the address was typed, as phones do
  const confirm = async letter => { const c = await page(); await c.goto(linkIn(letter)); await c.getByText('Use this email address for InkLists?').waitFor(); return c; };
  await job('someone adds their address in Settings', async () => {
    await p.getByLabel('Username', { exact: true }).fill('Cat'); await p.getByLabel('Password', { exact: true }).fill('Cat-password'); await press(p, 'Sign in');
    await p.getByText('Add your email').waitFor(); await p.screenshot({ path: 'test-results/email-ask.png' }); await press(p, 'Settings'); await p.getByText('Not added yet.').waitFor(); await press(p, 'Add email');
    await p.getByLabel('Email address').fill('cat@home.test'); await p.getByLabel('Your InkLists password').fill('oops'); await press(p, 'Send me a link'); await p.getByText('That is not your InkLists password.').waitFor(); await p.screenshot({ path: 'test-results/email-add.png' });
    await p.getByLabel('Your InkLists password').fill('Cat-password'); await press(p, 'Send me a link'); await p.locator('main').getByText('Open the link we sent to cat@home.test').waitFor();
    await press(p, 'All lists'); await p.getByText('Confirm your email').waitFor(); await p.screenshot({ path: 'test-results/email-waiting.png' });
    const letter = await mail.next(1), c = await confirm(letter); await c.screenshot({ path: 'test-results/email-confirm.png' }); must((await call(s, 'people', {}, ann)).people.find(x => x.name === 'Cat').has_email === false, 'opening it was enough, without a tap');
    await press(c, 'Confirm my email'); await c.getByText('cat@home.test is confirmed for Cat.').waitFor(); await c.getByRole('link', { name: 'Go to InkLists' }).waitFor();
    const before = await page(); await before.goto(linkIn(letter).replace('/confirm#', '/#confirm=')); await before.getByRole('button', { name: 'Confirm my email' }).waitFor(); // as it was emailed at first
    await c.reload(); await press(c, 'Confirm my email'); await c.getByText('This link was used already, or it is too old.').waitFor();
    await p.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); await p.getByText('Confirm your email').waitFor({ state: 'hidden' }); // back in the app
    await press(p, 'Settings'); await p.getByRole('button', { name: 'Remove email' }).waitFor(); must((await p.locator('main').innerText()).includes('cat@home.test') && !(await p.locator('main').innerText()).includes('Open the link'), 'it still waits');
  });
  const q = await page(); await q.goto('/');
  await job('a tap beside the box keeps what is typed there, and an email address is no username', async () => {
    await press(p, 'Change email'); await p.getByLabel('Email address').fill('half@'); await p.mouse.click(5, 5); must(await p.getByLabel('Email address').inputValue() === 'half@', 'it is gone'); await press(p, 'Cancel');
    const o = await page(); await o.goto('/#/forgot'); await o.getByLabel('Username').fill('cat@home.test'); await press(o, 'Email me a link'); await o.getByText('Type your username here, not your email address.').waitFor();
  });
  await job('someone who forgot their password gets back in by email', async () => {
    await forgot(q); await q.getByRole('heading', { name: 'Forgot password' }).waitFor(); await q.screenshot({ path: 'test-results/email-forgot.png' });
    await q.getByLabel('Username').fill('Cat'); await press(q, 'Email me a link'); await q.getByText('If Cat has added an email address').waitFor(); await q.screenshot({ path: 'test-results/email-sent.png' });
    const known = await q.locator('main').innerText(); await press(q, 'Sign in'); await forgot(q); await q.getByLabel('Username').fill('Zed'); await press(q, 'Email me a link'); await q.getByText('If Zed has added').waitFor();
    must(known.replaceAll('Cat', 'Zed') === await q.locator('main').innerText(), 'the page tells who has an address');
    await q.goto(linkIn(await mail.next(2))); await q.getByText('Choose a new password. Your other devices will be signed out.').waitFor(); await q.screenshot({ path: 'test-results/email-new.png' });
    await q.getByLabel(/^New password/).fill('Cat-new-password'); await q.getByLabel('The same password again').fill('Cat-new-password'); await press(q, 'Save and open my lists'); await q.getByRole('heading', { name: 'Lists', exact: true }).waitFor();
    must(!q.url().includes('invite='), q.url());
    await p.getByText('Cat was signed out on this device.').waitFor();
  });
  const r = await page(); await r.goto('/');
  await job('an admin sees who can do that, and someone can take their address away', async () => {
    await r.getByLabel('Username', { exact: true }).fill('Ann'); await r.getByLabel('Password', { exact: true }).fill('Ann-password'); await press(r, 'Sign in'); await press(r, 'Settings');
    await r.getByRole('listitem').filter({ hasText: 'Cat' }).filter({ hasText: 'Email added' }).first().waitFor(); must(!(await r.locator('main').innerText()).includes('home.test'), 'the address shows'); await r.screenshot({ path: 'test-results/email-admin.png', fullPage: true });
    await press(q, 'Settings'); await press(q, 'Remove email'); await q.getByText('Not added yet.').waitFor();
  });
  await job('an admin is told when the mailbox stops working, and when it works again', async () => {
    freely(); mail.refuse = 'AUTH'; await call(s, 'email/change', { email: 'ann@home.test', password: 'Ann-password' }, ann);
    await press(r, 'All lists'); await press(r, 'Settings'); await r.getByText('InkLists can’t send email.').waitFor(); await r.getByText('said no at sign-in (550)').waitFor(); await r.screenshot({ path: 'test-results/email-failed.png' });
    await press(q, 'All lists'); await press(q, 'Settings'); await q.getByRole('heading', { name: 'Your email' }).waitFor(); must(await q.getByText('can’t send email').count() === 0, 'someone else sees it too');
    mail.refuse = null; await mail.command(['mail-test', 'ann@home.test']); await press(r, 'All lists'); await press(r, 'Settings'); await r.getByRole('heading', { name: 'Your email' }).waitFor(); must(await r.getByText('can’t send email').count() === 0, 'it still says so');
  });
  // Joining: the address is asked for with the password, and nobody has to give one
  const { person: joiner } = await call(s, 'people/add', { name: 'Dee' }, ann), join = async (invite, email) => {
    const j = await page(); await j.goto(`/#invite=${invite}`); await j.getByLabel(/^New password/).fill('Join-password'); await j.getByLabel('The same password again').fill('Join-password');
    if (email) await j.getByLabel(/^Email address/).fill(email); return j;
  }, inLists = j => j.getByRole('heading', { name: 'Lists', exact: true }).waitFor();
  await job('someone new gives an address while joining, and it counts once the link is opened', async () => {
    freely(); const j = await join(joiner.invite, 'dee@home.test'); await j.screenshot({ path: 'test-results/email-joining.png', fullPage: true }); await press(j, 'Save and open my lists');
    await inLists(j); await j.getByText('Open the link we sent to dee@home.test').waitFor(); await j.screenshot({ path: 'test-results/email-joined.png' });
    await j.route('**/api/v1/email', r => r.abort()); await j.reload(); await inLists(j); await j.waitForTimeout(700); must(!await j.getByText('Confirm your email').isVisible(), 'it knows without asking');
    await j.unroute('**/api/v1/email'); await j.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); await j.getByText('Confirm your email').waitFor(); // it keeps asking, also after a bad signal
    await press(j, 'Settings'); await j.locator('main').getByText('Open the link we sent to dee@home.test').waitFor();
    const c = await confirm(mail.letters.findLast(l => l.to === 'dee@home.test')); await press(c, 'Confirm my email'); await c.getByText('dee@home.test is confirmed for Dee.').waitFor();
    await j.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); await j.getByRole('button', { name: 'Remove email' }).waitFor(); await press(j, 'All lists');
    await j.reload(); await inLists(j); await j.waitForTimeout(700); must(await j.getByText('Confirm your email').count() === 0, 'it still asks');
    await press(j, 'Settings'); await j.locator('main').getByText('dee@home.test').waitFor();
    const { invite } = await call(s, 'people/invite', { id: joiner.id }, ann), again = await join(invite); must(await again.getByLabel(/^Email address/).count() === 0, 'a new password link asks for it too');
  });
  await job('without one they just get in', async () => {
    const j = await join((await call(s, 'people/add', { name: 'Eli' }, ann)).person.invite); await press(j, 'Save and open my lists'); await inLists(j); await j.getByText('Add your email').waitFor();
    let free; const held = new Promise(r => { free = r; }); await j.route('**/api/v1/email', async r => { await held; await r.continue(); }); await j.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await press(j, 'Not now'); await j.getByText('Add your email').waitFor({ state: 'hidden' }); free(); await j.waitForTimeout(500); must(!await j.getByText('Add your email').isVisible(), 'a late answer brought it back'); await j.unroute('**/api/v1/email'); await press(j, 'Settings'); await press(j, 'All lists'); await j.waitForTimeout(700); must(!await j.getByText('Add your email').isVisible(), 'Not now did not last');
    await j.reload(); await j.getByText('Add your email').waitFor(); // opened again
  });
  await job('when the email cannot be sent they still get in, and are told', async () => {
    freely(); mail.refuse = 'RCPT'; const j = await join((await call(s, 'people/add', { name: 'Fay' }, ann)).person.invite, 'fay@home.test'); await press(j, 'Save and open my lists'); await inLists(j);
    await j.getByText(/^Your email address was not saved\..*You can add it in Settings\.$/).waitFor(); mail.refuse = null;
  });
  await mail.command(['mail-off']);
  await job('without a mailbox the forgot page says what to do instead', async () => {
    freely(); const z = await page(); await z.goto('/#/forgot'); await z.getByLabel('Username').fill('Cat'); await press(z, 'Email me a link'); await z.getByText('This InkLists cannot send email.').waitFor();
    await press(q, 'All lists'); await press(q, 'Settings'); await q.getByRole('heading', { name: 'Signed-in devices' }).waitFor(); must(await q.getByRole('heading', { name: 'Your email' }).count() === 0, 'it still asks for an address');
    const j = await join((await call(s, 'people/add', { name: 'Gus' }, ann)).person.invite); must(await j.getByLabel(/^Email address/).count() === 0, 'joining asks for an address');
  });
  check('no secret is in the log', !/invite=|confirm[=#]|home\.test|mailbox-secret|[0-9a-f]{48}/.test(s.log()));
  check('the server logged no errors', !/inklists:|Fatal|Warning|Deprecated/.test(s.log()), s.log().match(/.*(inklists:|Fatal|Warning|Deprecated).*/g));
} finally { await browser?.close(); mail.stop(); await s.stop(); }
finish('email screens');
