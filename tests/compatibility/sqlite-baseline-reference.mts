import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdir, readFile, stat, writeFile} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {compilerExecutable} from '../../scripts/typescript-compiler.mts';

const root = fileURLToPath(new URL('../../', import.meta.url));
const archive = path.resolve(root, '../.archive/pre-typescript-2026-11-17/legacy-workspace');
const sourceRoot = path.join(archive, 'ra-workbench-sdk/packages/core');
const output = path.join(root, '.tmp/stages-1-2/sqlite-reference/core');

export interface LegacyAgentReference {
  createAgentConversationProjection(conversationId: string): unknown;
  decodeAgentEvent(value: unknown): unknown;
  applyAgentEvents(state: unknown, events: readonly unknown[]): unknown;
}

export async function loadLegacyAgentReference(): Promise<{agent: LegacyAgentReference; hashes: Record<string, string>; events: unknown[]}> {
  const config = path.join(output, 'tsconfig.json');
  await mkdir(output, {recursive: true});
  await writeFile(config, JSON.stringify({compilerOptions: {
    target: 'ES2022', module: 'ESNext', moduleResolution: 'Bundler',
    rootDir: sourceRoot, outDir: output, rewriteRelativeImportExtensions: true,
    skipLibCheck: true, noEmitOnError: true,
  }, files: [path.join(sourceRoot, 'src/agent/index.ts')], include: []}, null, 2));
  const compile = spawnSync(process.execPath, [compilerExecutable(), '-p', config, '--pretty', 'false'], {
    cwd: root, encoding: 'utf8',
  });
  if (compile.status !== 0) throw new Error(`LEGACY_PUBLIC_REFERENCE_COMPILE_FAILED\n${compile.stdout ?? ''}${compile.stderr ?? ''}`);
  const listed = spawnSync(process.execPath, [compilerExecutable(), '-p', config, '--listFilesOnly'], {
    cwd: root, encoding: 'utf8',
  });
  if (listed.status !== 0) throw new Error(`LEGACY_PUBLIC_REFERENCE_INVENTORY_FAILED\n${listed.stdout ?? ''}${listed.stderr ?? ''}`);
  const files = listed.stdout.split(/\r?\n/u)
    .filter(file => file.startsWith(sourceRoot + path.sep) && file.endsWith('.ts'))
    .map(file => path.relative(sourceRoot, file));
  const hashes: Record<string, string> = {};
  for (const relative of files) {
    const source = await readFile(path.join(sourceRoot, relative), 'utf8');
    hashes[relative] = digest(source);
  }
  for (const relative of files) {
    const emitted = path.join(output, relative.replace(/\.ts$/, '.js'));
    const source = await readFile(emitted, 'utf8');
    const rewrite = (specifier: string): string => {
      if (!specifier.startsWith('.') || /\.(?:[cm]?[jt]sx?|json)$/u.test(specifier)) return specifier;
      return `${specifier}.js`;
    };
    const rewritten = source
      .replace(/(\bfrom\s*["'])(\.{1,2}\/[^"']+)(["'])/gu, (_match, prefix: string, specifier: string, quote: string) => `${prefix}${rewrite(specifier)}${quote}`)
      .replace(/(\bimport\s*)(["'])(\.{1,2}\/[^"']+)(\2)/gu, (_match, prefix: string, quote: string, specifier: string, close: string) => `${prefix}${quote}${rewrite(specifier)}${close}`)
      .replace(/(\bimport\(\s*["'])(\.{1,2}\/[^"']+)(["']\s*\))/gu, (_match, prefix: string, specifier: string, suffix: string) => `${prefix}${rewrite(specifier)}${suffix}`);
    if (rewritten !== source) await writeFile(emitted, rewritten);
  }
  await writeFile(path.join(output, 'package.json'), JSON.stringify({name: '@research-assistant/core',
    version: '0.1.0-historical-reference', private: true, type: 'module', exports: {'./agent': './src/agent/index.js'}}, null, 2) + '\n');
  await writeFile(path.join(output, 'receipt.json'), JSON.stringify({kind: 'historical-reference-only',
    sourceRevision: '864a8e559bad8324e60bd030f61c1c7e3c06fc43', entry: '@research-assistant/core/agent',
    compiler: 'typescript-7-cli', sources: hashes}, null, 2) + '\n');
  const agent: unknown = await import(pathToFileURL(path.join(output, 'src/agent/index.js')).href);
  assert.ok(typeof agent === 'object' && agent !== null);
  for (const name of ['createAgentConversationProjection', 'decodeAgentEvent', 'applyAgentEvents']) {
    assert.equal(typeof Reflect.get(agent, name), 'function');
  }
  const encoded = await readFile(path.join(archive, 'ra-workbench/tests/fixtures/agent-rollback-events-v1.json'), 'utf8');
  const events: unknown = JSON.parse(encoded);
  assert.ok(Array.isArray(events));
  hashes['agent-rollback-events-v1.json'] = digest(encoded);
  return {agent: agent as LegacyAgentReference, hashes, events};
}

export async function loadLegacyNoteQuery(): Promise<{
  sortKey(text: string): Uint8Array;
  text: {fold(text: string): string; displayTitle(body: string, quote: string, fallback: string): string};
  receipt: unknown;
}> {
  const directory = path.join(root, '.tmp/stages-1-2/original/ra-workbench/.dependencies/sdk/note-query/web');
  const receipt: unknown = JSON.parse(await readFile(path.join(directory, 'receipt.json'), 'utf8'));
  assert.ok(typeof receipt === 'object' && receipt !== null && 'artifactHashes' in receipt
    && typeof receipt.artifactHashes === 'object' && receipt.artifactHashes !== null);
  for (const [file, expected] of Object.entries(receipt.artifactHashes)) {
    assert.equal(digest(await readFile(path.join(directory, file))), expected);
  }
  const module: unknown = await import(pathToFileURL(path.join(directory, 'research_note_query_wasm.js')).href);
  assert.ok(typeof module === 'object' && module !== null);
  for (const name of ['initSync', 'note_sort_key', 'note_fold', 'note_display_title', 'note_collation_version']) {
    assert.equal(typeof Reflect.get(module, name), 'function');
  }
  const query = module as {initSync(input: {module: Buffer}): unknown; note_sort_key(text: string): Uint8Array;
    note_fold(text: string): string; note_display_title(body: string, quote: string, fallback: string): string;
    note_collation_version(): string};
  query.initSync({module: await readFile(path.join(directory, 'research_note_query_wasm_bg.wasm'))});
  assert.equal(query.note_collation_version(), 'icu4x-2.3.1/zh-CN/kn-primary/v1');
  return {sortKey: query.note_sort_key, text: {fold: query.note_fold, displayTitle: query.note_display_title}, receipt};
}

async function resolveSource(filename: string): Promise<string> {
  for (const candidate of [filename, filename + '.ts', path.join(filename, 'index.ts')]) {
    try {if ((await stat(candidate)).isFile()) return candidate;} catch (cause) {
      if (typeof cause !== 'object' || cause === null || !('code' in cause) || cause.code !== 'ENOENT') throw cause;
    }
  }
  throw new Error('LEGACY_PUBLIC_IMPORT_UNRESOLVED ' + path.relative(sourceRoot, filename));
}

function digest(value: string | Buffer): string {return createHash('sha256').update(value).digest('hex');}
