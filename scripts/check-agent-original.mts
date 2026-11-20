import {execFileSync} from 'node:child_process';
import {cp, mkdir, readFile, readdir, realpath, rm, symlink, writeFile} from 'node:fs/promises';
import {findPackageJSON} from 'node:module';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {compilerExecutable} from './typescript-compiler.mts';

const root = fileURLToPath(new URL('../', import.meta.url));
if (process.argv.length !== 2) throw new Error('AGENT_ORIGINAL_CHECK_ARGUMENT_INVALID');
const output = path.join(root, '.tmp/agent-core-contracts');
await rm(output, {recursive: true, force: true});
execFileSync(compilerExecutable(), ['-p', 'packages/agent-core/tsconfig.tests.json', '--pretty', 'false'], {cwd: root, stdio: 'inherit'});
const original = path.join(root, 'packages/agent-core/package.json');
const metadata = JSON.parse(await readFile(original, 'utf8')) as {name: string; exports: unknown; dependencies: Record<string, string>};
function emittedExports(value: unknown): unknown {
  if (typeof value === 'string') return value.replace('./lib/', './src/');
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, emittedExports(child)]));
  return value;
}
const owner = path.join(output, 'packages/agent-core');
// Self-imports and original source-relative imports resolve to the same emitted
// producer. The private test compiler paths never alias a sibling SDK source.
await writeFile(path.join(owner, 'package.json'), JSON.stringify({...metadata, type: 'module', exports: emittedExports(metadata.exports)}) + '\n');
for (const name of Object.keys(metadata.dependencies)) {
  const manifest = findPackageJSON(name, original);
  if (manifest === undefined) throw new Error('AGENT_ORIGINAL_CHECK_DEPENDENCY_MISSING: ' + name);
  const target = path.join(owner, 'node_modules', name); await mkdir(path.dirname(target), {recursive: true});
  await symlink(await realpath(path.dirname(manifest)), target, 'dir');
}
const fixtures = path.join(output, 'tests/fixtures'); await mkdir(fixtures, {recursive: true});
for (const name of await readdir(path.join(root, 'tests/fixtures'))) {
  if (name.startsWith('agent-') && name.endsWith('.json')) await cp(path.join(root, 'tests/fixtures', name), path.join(fixtures, name));
}
async function tests(directory: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(directory, {withFileTypes: true})) {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) found.push(...await tests(file));
    else if (entry.isFile() && entry.name.endsWith('.test.mjs')) found.push(file);
  }
  return found.sort();
}
const files = await tests(path.join(owner, 'tests/original'));
if (files.length === 0) throw new Error('AGENT_ORIGINAL_CHECK_TESTS_MISSING');
execFileSync(process.execPath, ['--no-experimental-strip-types', '--test', '--test-concurrency=1', '--test-timeout=30000', ...files], {cwd: root, stdio: 'inherit'});
console.log(JSON.stringify({status: 'passed', originalTestFiles: files.length, emittedJavaScript: true}));
