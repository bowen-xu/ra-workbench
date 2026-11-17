import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdir, readFile, stat, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import ts from 'typescript';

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
  const files = ['src/agent/index.ts'];
  const hashes: Record<string, string> = {};
  for (let index = 0; index < files.length; index++) {
    const relative = files[index];
    assert.ok(relative);
    if (hashes[relative]) continue;
    const source = await readFile(path.join(sourceRoot, relative), 'utf8');
    hashes[relative] = digest(source);
    const destination = path.join(output, relative.replace(/\.ts$/, '.js'));
    await mkdir(path.dirname(destination), {recursive: true});
    if (relative.endsWith('.json')) {
      await writeFile(destination, source);
      continue;
    }
    const transformed = ts.transpileModule(source, {fileName: relative, compilerOptions: {
      target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, verbatimModuleSyntax: false,
    }}).outputText;
    const parsed = ts.createSourceFile(destination, transformed, ts.ScriptTarget.ES2022, true, ts.ScriptKind.JS);
    const edits: {start: number; end: number; value: string}[] = [];
    for (const statement of parsed.statements) {
      if (!ts.isImportDeclaration(statement) && !ts.isExportDeclaration(statement)) continue;
      const specifier = statement.moduleSpecifier;
      if (!specifier || !ts.isStringLiteral(specifier) || !specifier.text.startsWith('.')) continue;
      const dependency = await resolveSource(path.resolve(path.dirname(path.join(sourceRoot, relative)), specifier.text));
      const sourceRelative = path.relative(sourceRoot, dependency);
      assert.ok(!sourceRelative.startsWith('..'), 'legacy public closure escaped core package');
      files.push(sourceRelative);
      const javascript = dependency.replace(/\.ts$/, '.js');
      let replacement = path.relative(path.dirname(path.join(sourceRoot, relative)), javascript).split(path.sep).join('/');
      if (!replacement.startsWith('.')) replacement = './' + replacement;
      edits.push({start: specifier.getStart(parsed), end: specifier.getEnd(), value: JSON.stringify(replacement)});
    }
    let javascript = transformed;
    for (const edit of edits.toReversed()) javascript = javascript.slice(0, edit.start) + edit.value + javascript.slice(edit.end);
    await writeFile(destination, javascript);
  }
  await writeFile(path.join(output, 'package.json'), JSON.stringify({name: '@research-assistant/core',
    version: '0.1.0-historical-reference', private: true, type: 'module', exports: {'./agent': './src/agent/index.js'}}, null, 2) + '\n');
  await writeFile(path.join(output, 'receipt.json'), JSON.stringify({kind: 'historical-reference-only',
    sourceRevision: '864a8e559bad8324e60bd030f61c1c7e3c06fc43', entry: '@research-assistant/core/agent',
    compiler: ts.version, sources: hashes}, null, 2) + '\n');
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
