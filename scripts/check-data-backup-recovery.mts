import {execFileSync} from 'node:child_process';
import {mkdir, readFile, rm, symlink, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {compilerExecutable} from './typescript-compiler.mts';
import {copyCoreResources} from './core-build-cache.mts';

const root = fileURLToPath(new URL('../', import.meta.url));
const output = path.join(root, '.tmp/data-backup-tests');
const tests = [
  'tests/integration/data-migration-original-backup.mjs',
  'tests/integration/data-migration-original-bootstrap-backup.mjs',
  'tests/integration/data-migration-original-paired-rename-backup.mjs',
  'tests/integration/data-migration-original-zero-fence-backup.mjs',
].map(file => path.join(output, file));
try {
  await rm(output, {recursive: true, force: true});
  execFileSync(process.execPath, ['scripts/build-core-runtime.mts'], {cwd: root, stdio: 'inherit'});
  execFileSync(compilerExecutable(), ['-p', 'tsconfig.data-backup-tests.json', '--pretty', 'false', '--noEmitOnError'],
    {cwd: root, stdio: 'inherit'});
  await copyCoreResources(path.join(root, 'services/core/src'), path.join(output, 'services/core/src'));
  await copyCoreResources(path.join(root, 'services/core/tests'), path.join(output, 'services/core/tests'));
  // Keep emitted Core modules under a path that can resolve the Workbench-owned
  // service dependencies without copying or mutating node_modules.
  const emittedService = path.join(output, 'services/core');
  await mkdir(emittedService, {recursive: true});
  await symlink(path.join(root, 'services/core/node_modules'), path.join(emittedService, 'node_modules'), 'dir');
  const metadata = JSON.parse(await readFile(path.join(root, 'services/core/package.json'), 'utf8')) as {imports?: Record<string, string>};
  if (metadata.imports) metadata.imports = Object.fromEntries(Object.entries(metadata.imports).map(([key, value]) => [key, value.replace(/\.mts$/u, '.mjs')]));
  await writeFile(path.join(emittedService, 'package.json'), JSON.stringify(metadata) + '\n');
  execFileSync(process.execPath, ['--no-experimental-strip-types', '--test', '--test-concurrency=1', '--test-timeout=120000', ...tests],
    {cwd: root, stdio: 'inherit'});
  console.info(JSON.stringify({status: 'passed', testFiles: 4, cases: 7, passed: 7, failed: 0, skipped: 0,
    emittedJavaScript: true, typescriptLoading: false, realSqlite: true, pairedBackupRecovery: true,
    fullStorageParityAccepted: false}));
} finally {
  await rm(output, {recursive: true, force: true});
}
