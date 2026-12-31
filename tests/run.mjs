// Everything, side by side.  node tests/run.mjs
import { spawn } from 'node:child_process';
const run = line => new Promise(r => { const [f, ...args] = line.split(' '); const c = spawn(process.execPath, [new URL(f, import.meta.url).pathname.replace(/^\/(\w:)/, '$1'), ...args], { stdio: 'inherit' }); c.on('exit', r); });
const codes = await Promise.all(['sync.mjs', 'login.mjs', 'email.mjs', 'email-screens.mjs', 'screens.mjs', 'completed.mjs', 'sharing.mjs', 'windows.mjs', 'doubletap.mjs phone', 'doubletap.mjs laptop', 'jobs.mjs', 'laptop.mjs', 'copy.mjs', 'updates.mjs', 'look.mjs'].map(run));
console.log(codes.every(c => c === 0) ? 'ALL PASSED' : 'SOMETHING FAILED');
process.exit(codes.every(c => c === 0) ? 0 : 1);
