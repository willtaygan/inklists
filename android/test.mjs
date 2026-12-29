// Runs the Android app's tests against a private copy of the server on this computer.
//   node android/test.mjs          the sync core, on this computer (needs a JDK 17 in JAVA_HOME and PHP)
//   node android/test.mjs phone    the whole app, on a running emulator (add its name after `phone` if there are several)
import { spawn } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startServer, person, admin, inviteOf, root, call } from '../tests/lib.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const run = (cmd, args, env = {}) => new Promise((done, failed) => {
  // Windows can only start a .bat through a shell.
  const o = { cwd: here, env: { ...process.env, ...env }, stdio: 'inherit' };
  const c = cmd.endsWith('.bat') ? spawn([cmd, ...args].map(a => `"${a}"`).join(' '), { ...o, shell: true }) : spawn(cmd, args, o);
  c.once('error', failed); // it could not be started
  c.once('exit', (code, signal) => { if (signal) console.log(`stopped by ${signal}`); done(code ?? 1); }); // stopped by a signal, there is no code: that is no pass
});
const gradle = join(here, process.platform === 'win32' ? 'gradlew.bat' : 'gradlew');

const server = await startServer();
try {
  const tokens = {};
  for (const n of ['A', 'B', 'C']) tokens[n] = await person(server, n, n === 'A');
  await call(server, 'people/can-invite', { id: (await call(server, 'sync', {}, tokens.B)).me.id, on: true }, tokens.A);
  const invite = inviteOf(admin(server.db, 'add-person', 'Dee'));
  if (process.argv[2] === 'phone') {
    const { phone } = await import('./test-phone.mjs');
    process.exitCode = await phone({ server, tokens, invite, run, gradle, here, device: process.argv[3] });
  } else {
    process.exitCode = await run(gradle, [':core:test', '--console=plain', ...process.argv.slice(2)], {
      INKLISTS_TEST_URL: server.url, INKLISTS_TEST_INVITE: invite, INKLISTS_TEST_CASES: join(root, 'docs/merge-cases.json'),
      ...Object.fromEntries(Object.entries(tokens).map(([n, t]) => [`INKLISTS_TEST_TOKEN_${n}`, t])) });
  }
  if (/inklists:|Fatal|Warning|Deprecated/.test(server.log())) { console.log('The server logged errors:\n' + server.log()); process.exitCode = 1; }
} finally { await server.stop(); }
