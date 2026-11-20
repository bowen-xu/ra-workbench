import {execFileSync} from 'node:child_process';
import {cp, mkdir, readFile, rm, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {compilerExecutable} from './typescript-compiler.mts';

const root = fileURLToPath(new URL('../', import.meta.url));
const service = path.join(root, 'services/core');
const output = path.join(service, 'lib');
const compiler = compilerExecutable();
const arguments_ = process.argv.slice(2);
if (arguments_.length > 1 || arguments_.some(value => value !== '--with-bootstrap-tests' && value !== '--with-content-tests')) {
  throw new Error('CORE_BUILD_ARGUMENT_INVALID');
}
const configuration = arguments_[0] === '--with-content-tests' ? 'services/core/tsconfig.content-tests.json'
  : arguments_.length === 0 ? 'services/core/tsconfig.build.json' : 'services/core/tsconfig.runtime-tests.json';

// Build the same public producers consumed by Core, including the pure Docling
// model contract. This does not build or start the Docling engine or any model.
for (const configuration of [
  'packages/node-runtime/tsconfig.json',
  'packages/agent-core/tsconfig.build.json',
  'packages/data-runtime/tsconfig.build.json',
  'services/docling/tsconfig.model-resources.json',
]) {
  execFileSync(compiler, ['-p', configuration, '--pretty', 'false'], {cwd: root, stdio: 'inherit'});
}
await rm(output, {recursive: true, force: true});
execFileSync(compiler, ['-p', configuration, '--pretty', 'false'],
  {cwd: root, stdio: 'inherit'});

// URL-relative original resources retain their source paths and bytes. Code is
// emitted only by TypeScript, never copied into the executable artifact as TS.
for (const directory of ['src', 'tests']) {
  await cp(path.join(service, directory), path.join(output, directory), {
    recursive: true,
    filter: file => !/\.(?:[cm]?ts|tsx)$/u.test(file),
  });
}
const metadata = JSON.parse(await readFile(path.join(service, 'package.json'), 'utf8')) as {
  imports: Record<string, string>;
};
const imports = Object.fromEntries(Object.entries(metadata.imports).map(([name, target]) =>
  [name, target.replace(/\.mts$/u, '.mjs')]));
await mkdir(output, {recursive: true});
await writeFile(path.join(output, 'package.json'), JSON.stringify({...metadata, imports}, null, 2) + '\n');
process.stdout.write('Core runtime emitted at services/core/lib (production profile).\n');
