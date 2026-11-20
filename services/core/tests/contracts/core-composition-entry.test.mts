import assert from 'node:assert/strict';
import {test} from 'node:test';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp, readFile, rm, writeFile, mkdir} from 'node:fs/promises';
import {fileURLToPath, pathToFileURL} from 'node:url';
import path from 'node:path';
import {decodeJsonValue, isJsonObject} from '@research-assistant/workbench-backend-sdk/json-wire';
import {MIGRATIONS} from '../../src/storage/migrations.mts';

const execute = promisify(execFile), root = fileURLToPath(new URL('../../../../', import.meta.url));
const entry = path.join(root, 'apps/desktop/src/bin/workbench-composition-check.mts');

test('production composition entry stays disabled with a development NODE_ENV', async () => {
  await assert.rejects(execute(process.execPath, ['--experimental-transform-types', entry],
    {cwd: root, env: {...process.env, NODE_ENV: 'development'}, timeout: 15_000}), cause => {
    assert.ok(cause instanceof Error && 'stderr' in cause && typeof cause.stderr === 'string');
    assert.match(cause.stderr, /workbench composition acceptance is development-only/); return true;
  });
});

test('explicit development profile executes original Core startup, save and paired reopen', async t => {
  const parent = path.join(root, '.tmp/tests/core-composition'); await mkdir(parent, {recursive: true});
  const temporary = await mkdtemp(path.join(parent, 'case-')); t.after(() => rm(temporary, {recursive: true, force: true}));
  const profiles = pathToFileURL(path.join(root, 'services/core/src/app/build-profiles/')).href;
  const appRoot = pathToFileURL(path.join(root, 'services/core/src/app/')).href;
  const loader = path.join(temporary, 'profile.mts');
  // Same two build aliases as the original dedicated debug + development-data profile.
  // Default package imports remain production-only.
  await writeFile(loader, `import {registerHooks} from 'node:module';
    registerHooks({resolve(specifier,context,nextResolve){
      if(context.parentURL?.startsWith(${JSON.stringify(appRoot)})){
        if(specifier==='#app-build-profile')return{url:new URL('development.mts',${JSON.stringify(profiles)}).href,shortCircuit:true};
        if(specifier==='#app-development-entries')return{url:new URL('development-entries.mts',${JSON.stringify(profiles)}).href,shortCircuit:true};
      }
      return nextResolve(specifier,context);
    }});`);
  const result = await execute(process.execPath, ['--experimental-transform-types', '--import', pathToFileURL(loader).href, entry],
    {cwd: root, timeout: 45_000, maxBuffer: 256 * 1024});
  const reply = decodeJsonValue(Buffer.from(result.stdout.trim()));
  assert.ok(isJsonObject(reply)); assert.equal(reply.ok, true); assert.deepEqual(reply.selectedPlugins, []);
  assert.equal(typeof reply.receiptPath, 'string');
  if (typeof reply.receiptPath !== 'string') assert.fail('original receipt path');
  const receiptPath = reply.receiptPath, directory = path.dirname(receiptPath);
  assert.equal(path.dirname(directory), path.join(root, '.tmp/plugin-architecture/runtime'));
  assert.match(path.basename(directory), /^composition-[0-9a-f-]{36}$/u);
  t.after(() => rm(directory, {recursive: true, force: true}));
  const receipt = decodeJsonValue(await readFile(receiptPath)); assert.ok(isJsonObject(receipt));
  for (const field of ['productionStoreFreshOpen', 'productionStructuredStartup', 'productionCoreNoteCommit',
    'independentHbsBaselinePreserved', 'productionStoreReopen']) assert.equal(receipt[field], true);
  assert.equal(receipt.migrationCount, BigInt(MIGRATIONS.length)); assert.equal(receipt.expectedMigrationCount, BigInt(MIGRATIONS.length));
  assert.equal(receipt.durableHbsReceiptCount, 1n); assert.equal(receipt.syntheticDataDirectory, directory);
  assert.deepEqual(receipt.selectedPlugins, []);
});
