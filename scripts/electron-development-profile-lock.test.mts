import assert from 'node:assert/strict';
import {once} from 'node:events';
import {spawn} from 'node:child_process';
import {mkdtemp, mkdir, rm} from 'node:fs/promises';
import {createServer as createNetServer} from 'node:net';
import {tmpdir} from 'node:os';
import {fileURLToPath, pathToFileURL} from 'node:url';
import path from 'node:path';
import {test} from 'node:test';
import {selectDevelopmentPort} from './electron-development.mts';

const helper = pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), 'electron-development.mts')).href;
function childCode(hold: boolean): string {
  return `import {acquireDevelopmentProfileLock} from ${JSON.stringify(helper)}; const file=await acquireDevelopmentProfileLock(process.argv[1]); console.log('locked'); ${hold ? 'process.stdin.resume();' : 'await file.close();'}`;
}

test('independent desktop development supervisors cannot share one profile', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'electron-profile-lock-')), profile = path.join(root, 'profile'); await mkdir(profile); t.after(() => rm(root, {recursive: true, force: true}));
  const first = spawn(process.execPath, ['--experimental-transform-types', '--input-type=module', '-e', childCode(true), profile], {stdio: ['pipe', 'pipe', 'pipe']});
  await once(first.stdout, 'data');
  const second = spawn(process.execPath, ['--experimental-transform-types', '--input-type=module', '-e', childCode(false), profile], {stdio: ['ignore', 'pipe', 'pipe']});
  const errors: Buffer[] = []; second.stderr.on('data', chunk => errors.push(Buffer.from(chunk)));
  const [secondCode, secondSignal] = await once(second, 'exit') as [number | null, NodeJS.Signals | null];
  assert.equal(secondSignal, null); assert.equal(secondCode, 1);
  assert.match(Buffer.concat(errors).toString(), /DESKTOP_DEV_PROFILE_BUSY/u);
  first.stdin.end(); await once(first, 'exit');
});

test('selectDevelopmentPort skips occupied ports and selects the next free port', async t => {
  const occupied = createNetServer();
  await new Promise<void>((resolve, reject) => {
    occupied.once('error', reject);
    occupied.listen(0, '127.0.0.1', resolve);
  });
  t.after(() => new Promise<void>(resolve => occupied.close(() => resolve())));
  const address = occupied.address();
  assert.ok(address !== null && typeof address !== 'string');
  const chosen = await selectDevelopmentPort(address.port);
  assert.notEqual(chosen, address.port);
  assert.ok(chosen >= 1024 && chosen <= 65535);
});

