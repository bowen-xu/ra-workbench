import assert from 'node:assert/strict';
import {execFile, spawn} from 'node:child_process';
import {once} from 'node:events';
import {chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {test, type TestContext} from 'node:test';
import {promisify} from 'node:util';
import {copyCoreResources, emitIncrementalProject, withCoreBuildLock} from './core-build-cache.mts';
import {compilerExecutable} from './typescript-compiler.mts';
const compile = promisify(execFile);

async function fixture(t: TestContext) {
  const base = path.resolve('.tmp/stages-3/core-build-cache-tests'); await mkdir(base, {recursive: true});
  const root = await mkdtemp(path.join(base, 'case-')); t.after(() => rm(root, {recursive: true, force: true}));
  await mkdir(path.join(root, 'src'));
  const file = (name: string) => path.join(root, name);
  await writeFile(file('src/leaf.mts'), 'export const value: number = 1;\n');
  await writeFile(file('src/main.mts'), "export {value} from './leaf.mjs';\n");
  await writeFile(file('src/unrelated.mts'), 'export const unrelated = true;\n');
  await writeFile(file('src/resource.json'), '{"original":true}\n');
  await writeFile(file('src/worker.sh'), '#!/bin/sh\nexit 0\n'); await chmod(file('src/worker.sh'), 0o755);
  const configuration = {compilerOptions: {target: 'ES2022', module: 'NodeNext', moduleResolution: 'NodeNext',
    strict: true, declaration: true, noEmitOnError: true, types: [], rootDir: 'src', outDir: 'lib'}, include: ['src/**/*.mts']};
  await writeFile(file('tsconfig.json'), JSON.stringify(configuration));
  const build = (configuration = 'tsconfig.json') => emitIncrementalProject({root, key: 'fixture', configuration,
    outputDirectory: 'lib', sourceDirectories: ['src'],
    compile: async buildInfo => {await compile(compilerExecutable(), ['-p', file(configuration), '--incremental', '--tsBuildInfoFile', buildInfo, '--pretty', 'false']);},
    prepareResources: () => copyCoreResources(file('src'), file('lib')),
  });
  return {root, file, build, configuration};
}

async function time(file: string): Promise<bigint> {return (await stat(file, {bigint: true})).mtimeNs;}

test('real TypeScript incremental emit preserves no-change artifacts and unrelated modules after a leaf edit', async t => {
  const {file, build} = await fixture(t);
  assert.equal((await build()).reused, false);
  assert.equal((await stat(file('lib/worker.sh'))).mode & 0o777, 0o755);
  const names = ['leaf.mjs', 'main.mjs', 'unrelated.mjs', 'resource.json'];
  const before = await Promise.all(names.map(name => time(file('lib/' + name))));
  assert.equal((await build()).reused, true);
  assert.deepEqual(await Promise.all(names.map(name => time(file('lib/' + name)))), before);
  await writeFile(file('src/leaf.mts'), 'export const value: number = 2;\n');
  assert.equal((await build()).reused, true);
  assert.match(await readFile(file('lib/leaf.mjs'), 'utf8'), /value = 2/u);
  assert.equal(await time(file('lib/unrelated.mjs')), before[2]);
  assert.equal(await time(file('lib/resource.json')), before[3]);
});

test('missing, changed or unexpected output and compiler state force a complete valid rebuild', async t => {
  const {file, build} = await fixture(t); await build();
  for (const fault of [
    () => rm(file('lib/leaf.mjs')),
    () => writeFile(file('lib/leaf.mjs'), 'invalid output'),
    () => writeFile(file('lib/unowned.mjs'), 'unexpected stale output'),
    () => writeFile(file('.cache/core-build/fixture.tsbuildinfo'), '{}'),
    () => chmod(file('lib/worker.sh'), 0o644),
  ]) {
    await fault(); assert.equal((await build()).reused, false);
    assert.match(await readFile(file('lib/leaf.mjs'), 'utf8'), /value = 1/u);
    assert.equal((await stat(file('lib/worker.sh'))).mode & 0o777, 0o755);
    await assert.rejects(stat(file('lib/unowned.mjs')), {code: 'ENOENT'});
  }
});

test('removed sources and resources cannot leave executable stale files, and profile switching resets outputs', async t => {
  const {file, build, configuration} = await fixture(t); await build();
  const unchanged = await time(file('lib/unrelated.mjs'));
  await writeFile(file('src/resource.json'), '{"original":false}\n');
  assert.equal((await build()).reused, true);
  assert.equal(await readFile(file('lib/resource.json'), 'utf8'), '{"original":false}\n');
  assert.equal(await time(file('lib/unrelated.mjs')), unchanged);
  await rm(file('src/unrelated.mts')); await rm(file('src/resource.json'));
  assert.equal((await build()).reused, false);
  for (const name of ['unrelated.mjs', 'unrelated.d.mts', 'resource.json']) await assert.rejects(stat(file('lib/' + name)), {code: 'ENOENT'});
  await writeFile(file('narrow.json'), JSON.stringify({...configuration, include: ['src/leaf.mts']}));
  assert.equal((await build('narrow.json')).reused, false);
  await assert.rejects(stat(file('lib/main.mjs')), {code: 'ENOENT'});
  assert.equal((await build()).reused, false); assert.match(await readFile(file('lib/main.mjs'), 'utf8'), /export/u);
});

test('compiler failures publish no success receipt and the next corrected build restores valid output', async t => {
  const {file, build} = await fixture(t); await build();
  const receipt = await readFile(file('.cache/core-build/fixture.json'), 'utf8');
  await writeFile(file('src/leaf.mts'), 'export const value: number = "wrong type";\n');
  await assert.rejects(build());
  assert.equal(await readFile(file('.cache/core-build/fixture.json'), 'utf8'), receipt);
  assert.match(await readFile(file('lib/leaf.mjs'), 'utf8'), /value = 1/u);
  await writeFile(file('src/leaf.mts'), 'export const value: number = 3;\n');
  await build(); assert.match(await readFile(file('lib/leaf.mjs'), 'utf8'), /value = 3/u);
});

test('changes inside the same compiler configuration invalidate the affected emit through TypeScript', async t => {
  const {file, build, configuration} = await fixture(t);
  await writeFile(file('src/leaf.mts'), '/** synthetic retained comment */\nexport const value: number = 1;\n');
  await build(); assert.match(await readFile(file('lib/leaf.mjs'), 'utf8'), /synthetic retained comment/u);
  await writeFile(file('tsconfig.json'), JSON.stringify({...configuration, compilerOptions: {...configuration.compilerOptions, removeComments: true}}));
  assert.equal((await build()).reused, true);
  assert.ok(!(await readFile(file('lib/leaf.mjs'), 'utf8')).includes('synthetic retained comment'));
});

test('one build owns shared output at a time and releases admission after an original failure', async t => {
  const {root} = await fixture(t), original = new Error('synthetic compiler failure');
  await assert.rejects(withCoreBuildLock(root, async () => {
    await assert.rejects(withCoreBuildLock(root, async () => undefined), /CORE_BUILD_LOCK_PRESENT/u);
    throw original;
  }), cause => cause === original);
  assert.equal(await withCoreBuildLock(root, async () => 7), 7);
});

test('an interrupted build drains its lock before a later compiler can enter', {timeout: 10000}, async t => {
  const {root} = await fixture(t);
  const program = `import {withCoreBuildLock} from ${JSON.stringify(new URL('./core-build-cache.mts', import.meta.url).href)};
    process.on('message',()=>{});
    await withCoreBuildLock(${JSON.stringify(root)}, async signal => {
      process.send('ready');
      await new Promise((resolve,reject) => signal.addEventListener('abort',()=>reject(signal.reason),{once:true}));
    }).catch(error => {if(error.message!=='CORE_BUILD_CANCELLED')throw error; process.exitCode=2;});
    process.disconnect();`;
  const child = spawn(process.execPath, ['--input-type=module', '--eval', program], {stdio: ['ignore', 'pipe', 'pipe', 'ipc']});
  t.after(() => {if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');});
  const exited = once(child, 'exit');
  await once(child, 'message'); child.kill('SIGINT');
  const [status, signal] = await exited; assert.equal(status, 2); assert.equal(signal, null);
  assert.equal(await withCoreBuildLock(root, async () => 9), 9);
});
