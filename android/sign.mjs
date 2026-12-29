// Sign the release build: node android/sign.mjs KEYSTORE. It asks for the key's password itself; nothing here sees or stores it.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url)), { ANDROID_HOME: sdk, JAVA_HOME: jdk } = process.env, key = process.argv[2];
const stop = why => { console.error(why); process.exit(1); };
if (!sdk || !jdk) stop('Set ANDROID_HOME and JAVA_HOME first.');
if (!key || !existsSync(key)) stop('Which key? Use: node android/sign.mjs KEYSTORE');
const unsigned = join(here, 'app/build/outputs/apk/release/app-release-unsigned.apk'), gradle = readFileSync(join(here, 'app/build.gradle.kts'), 'utf8');
if (!existsSync(unsigned)) stop('Build it first: ./gradlew :app:assembleRelease, in the android folder.');
const tool = args => spawnSync(join(jdk, 'bin', 'java'), ['-jar', join(sdk, 'build-tools/35.0.0/lib/apksigner.jar'), ...args], { stdio: args[0] === 'sign' ? 'inherit' : 'pipe', encoding: 'utf8' });
const out = join(here, '../build', `inklists-${gradle.match(/versionName = "(.+?)"/)[1]}.apk`);
mkdirSync(dirname(out), { recursive: true }); rmSync(out, { force: true });
if (tool(['sign', '--ks', key, '--ks-key-alias', 'inklists', '--out', out, unsigned]).status !== 0) { rmSync(out, { force: true }); stop('Not signed. Was the password right? Nothing was changed: run it again.'); }
const seen = tool(['verify', '--print-certs', out]);
if (seen.status !== 0) { rmSync(out, { force: true }); stop(`The signature is not right.\n${seen.stderr}`); }
console.log(`Signed: ${out}\nKey:  ${seen.stdout.match(/SHA-256 digest: (\w+)/)[1]}\nFile: ${createHash('sha256').update(readFileSync(out)).digest('hex')}`);
