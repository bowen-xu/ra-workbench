/** Core's `core.external-files` participant: what it reports about a user's
 * path, the archives it accepts, and the imports it refuses without leaving
 * a file behind. The package here is one Core has never seen. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {crc32, deflateRawSync} from 'node:zlib';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {code, fixture, json, sdk, start, writePackage} from './plugin-data-fixture.mts';

const BACKEND = `#!/usr/bin/env node
import {serveBackend, BackendFailure} from ${JSON.stringify(sdk)};
await serveBackend({
  async inspect({payload, callParticipant}) {return callParticipant('core.external-files', 'inspectPath', payload.args);},
  async import_path({payload, callParticipant}) {return callParticipant('core.external-files', 'importPathToWorkspace', payload.args);},
  async import_files({payload, callParticipant}) {return callParticipant('core.external-files', 'importFilesToWorkspace', payload.args);},
  async import_then_fail({payload, callParticipant}) {
    await callParticipant('core.external-files', 'importFilesToWorkspace', payload.args);
    throw new BackendFailure('sample_forced_rollback', 'after import');
  },
  async workspace({payload, callParticipant}) {return callParticipant('core.workspace-files', payload.action, payload.args);},
}, {input: process.stdin, write: bytes => process.stdout.write(bytes)});
`;

const OPERATIONS = [['inspect', 'read'], ['import_path', 'write'], ['import_files', 'write'], ['import_then_fail', 'write'], ['workspace', 'write']] as const;

type Args = Readonly<Record<string, JsonValue>>;
type Listed = {readonly files: readonly {readonly relativePath: string; readonly byteSize: number; readonly sha256: string}[]};

interface ZipMember {
  readonly name: string;
  readonly bytes: Buffer;
  readonly method?: number;
  readonly flags?: number;
  readonly attributes?: number;
}

/** A small ZIP archive: local headers, then its central directory. */
function zip(members: readonly ZipMember[]): Buffer {
  const local: Buffer[] = [], central: Buffer[] = [];
  let offset = 0;
  for (const member of members) {
    const name = Buffer.from(member.name, 'utf8'), method = member.method ?? 0;
    const data = method === 8 ? deflateRawSync(member.bytes) : member.bytes;
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0); header.writeUInt16LE(20, 4); header.writeUInt16LE(member.flags ?? 0, 6); header.writeUInt16LE(method, 8);
    header.writeUInt32LE(crc32(member.bytes), 14); header.writeUInt32LE(data.byteLength, 18); header.writeUInt32LE(member.bytes.byteLength, 22);
    header.writeUInt16LE(name.byteLength, 26);
    const record = Buffer.alloc(46);
    record.writeUInt32LE(0x02014b50, 0); record.writeUInt16LE(20, 4); record.writeUInt16LE(20, 6); record.writeUInt16LE(member.flags ?? 0, 8);
    record.writeUInt16LE(method, 10); record.writeUInt32LE(crc32(member.bytes), 16); record.writeUInt32LE(data.byteLength, 20);
    record.writeUInt32LE(member.bytes.byteLength, 24); record.writeUInt16LE(name.byteLength, 28); record.writeUInt32LE(member.attributes ?? 0, 38);
    record.writeUInt32LE(offset, 42);
    local.push(Buffer.concat([header, name, data])); central.push(Buffer.concat([record, name]));
    offset += header.byteLength + name.byteLength + data.byteLength;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(members.length, 8); end.writeUInt16LE(members.length, 10);
  end.writeUInt32LE(directory.byteLength, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directory, end]);
}

const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');

/** A refusal with the code whose message carries the part. */
const codeWith = (expected: string, part: string) => (cause: unknown): boolean => {
  assert.ok(code(expected)(cause));
  assert.ok(cause instanceof Error && cause.message.includes(part), String(cause));
  return true;
};

/** A user's directory outside the application's data, with a file per entry. */
async function filesIn(parent: string, files: Readonly<Record<string, string>>): Promise<string> {
  const directory = await mkdtemp(join(parent, 'user-'));
  for (const [name, content] of Object.entries(files)) {
    await mkdir(join(directory, name, '..'), {recursive: true});
    await writeFile(join(directory, name), content);
  }
  return directory;
}

test('Core external files: inspection, bounded archives, and imports that leave nothing behind when refused', async t => {
  const f = await fixture(t);
  await writePackage(join(f.packages, 'sample-part'), 'sample-part', [], {
    participants: ['core.external-files', 'core.workspace-files'], backend: BACKEND, statements: {}, operations: OPERATIONS,
  });
  const app = await start(t, f, 15_000);
  let requests = 0;
  const run = (operation: string, args: Args) => app.run(operation, args, `req-${++requests}`, 'sample-part');
  const list = async (scope: string): Promise<string[]> => {
    const listed: {entries: {relativePath: string}[]} = json(await run('workspace', {action: 'list', args: {scope}}));
    return listed.entries.map(entry => entry.relativePath);
  };

  // 1. A directory is listed without the hidden names file dialogs add; a
  //    plain file is reported as itself unless archives are asked for.
  const source = await filesIn(f.root, {'main.tex': '\\documentclass{article}', 'refs.bib': '@article{a}', '.hidden': 'x', '__MACOSX/._junk': 'x'});
  const plain: {kind: string; fileCount: number; byteSize: number; files: string[]} = json(await run('inspect', {args: {sourcePath: source}}));
  assert.deepEqual([plain.kind, plain.fileCount, plain.files], ['directory', 2, ['main.tex', 'refs.bib']]);
  assert.equal(plain.byteSize, Buffer.byteLength('\\documentclass{article}') + Buffer.byteLength('@article{a}'));
  const hidden: {files: string[]} = json(await run('inspect', {args: {sourcePath: source, includeHidden: true}}));
  // Names are listed in locale order.
  assert.deepEqual(hidden.files, ['__MACOSX/._junk', '.hidden', 'main.tex', 'refs.bib']);
  const single: {kind: string; name: string; byteSize: number} = json(await run('inspect', {args: {sourcePath: join(source, 'main.tex'), archives: false}}));
  assert.deepEqual([single.kind, single.name, single.byteSize], ['file', 'main.tex', Buffer.byteLength('\\documentclass{article}')]);
  await assert.rejects(() => run('inspect', {args: {sourcePath: 'relative/main.tex'}}), code('invalid_input'));
  await assert.rejects(() => run('inspect', {args: {sourcePath: join(f.root, 'missing')}}), code('not_found'));
  await assert.rejects(() => run('inspect', {args: {sourcePath: source, includeHidden: 'yes'}}), code('invalid_input'));
  await symlink(source, join(f.root, 'linked'));
  await assert.rejects(() => run('inspect', {args: {sourcePath: join(f.root, 'linked')}}), code('unsafe_path'));

  // 2. A ZIP archive is checked as a whole: one wrapper folder is dropped,
  //    archive noise is skipped, every entry is verified, and what is
  //    encrypted, linked, foreign-compressed, duplicated or escaping is refused.
  const contents = [Buffer.from('\\documentclass{article}\\cite{a}', 'utf8'), Buffer.from('@article{a, title = {A}}', 'utf8')];
  const archivePath = join(f.root, 'bundle.zip');
  await writeFile(archivePath, zip([
    {name: 'bundle/', bytes: Buffer.alloc(0)},
    {name: 'bundle/main.tex', bytes: contents[0]!},
    {name: 'bundle/refs.bib', bytes: contents[1]!, method: 8},
    {name: '__MACOSX/._main.tex', bytes: Buffer.from('noise')},
    {name: '.DS_Store', bytes: Buffer.from('noise')},
  ]));
  const inspected: {kind: string; fileCount: number; byteSize: number; files: string[]} = json(await run('inspect', {args: {sourcePath: archivePath}}));
  assert.deepEqual([inspected.kind, inspected.fileCount, inspected.files], ['zip', 2, ['main.tex', 'refs.bib']]);
  assert.equal(inspected.byteSize, contents.reduce((total, bytes) => total + bytes.byteLength, 0));
  // One changed byte in an entry's data fails its checksum.
  const corrupt = Buffer.from(await readFile(archivePath));
  const changed = corrupt.indexOf(contents[0]!);
  corrupt[changed] = corrupt[changed]! ^ 0xff;
  const corruptPath = join(f.root, 'corrupt.zip');
  await writeFile(corruptPath, corrupt);
  await assert.rejects(() => run('inspect', {args: {sourcePath: corruptPath}}), codeWith('invalid_input', '校验失败'));
  const refusedArchive = async (members: readonly ZipMember[], label: string, expected: string): Promise<void> => {
    const refusedPath = join(f.root, `refused-${label}.zip`);
    await writeFile(refusedPath, zip(members));
    await assert.rejects(() => run('inspect', {args: {sourcePath: refusedPath}}), code(expected));
  };
  const text = Buffer.from('x');
  await refusedArchive([{name: 'main.tex', bytes: text, flags: 0x01}], 'encrypted', 'invalid_input');
  await refusedArchive([{name: 'main.tex', bytes: text, method: 12}], 'method', 'invalid_input');
  await refusedArchive([{name: 'main.tex', bytes: text, attributes: 0xa1ff0000}], 'symlink', 'unsafe_path');
  await refusedArchive([{name: '../escape.tex', bytes: text}], 'escape', 'invalid_input');
  await refusedArchive([{name: 'main.tex', bytes: text}, {name: 'main.tex', bytes: Buffer.from('y')}], 'twice', 'invalid_input');
  await writeFile(join(f.root, 'not-an-archive.zip'), Buffer.from('this is not a zip archive at all, sorry'));
  await assert.rejects(() => run('inspect', {args: {sourcePath: join(f.root, 'not-an-archive.zip')}}), code('invalid_input'));

  // 3. A directory and an archive are brought into a scope under the same
  //    rules; each file is reported with the hash of what was written.
  const fromDirectory: Listed = json(await run('import_path', {args: {sourcePath: source, scope: 'scope-dir', includeHidden: true}}));
  assert.deepEqual(fromDirectory.files.map(file => file.relativePath), ['__MACOSX/._junk', '.hidden', 'main.tex', 'refs.bib']);
  assert.equal(fromDirectory.files.find(file => file.relativePath === 'refs.bib')?.sha256, sha256(Buffer.from('@article{a}')));
  assert.deepEqual(await list('scope-dir'), ['.hidden', '__MACOSX', '__MACOSX/._junk', 'main.tex', 'refs.bib']);
  const fromArchive: Listed = json(await run('import_path', {args: {sourcePath: archivePath, scope: 'scope-zip', subpath: 'source'}}));
  assert.deepEqual(fromArchive.files.map(file => [file.relativePath, file.byteSize, file.sha256]), [
    ['main.tex', contents[0]!.byteLength, sha256(contents[0]!)],
    ['refs.bib', contents[1]!.byteLength, sha256(contents[1]!)],
  ]);
  assert.deepEqual(await readdir(join(app.store.pluginWorkspacesDirectory(), 'sample-part', 'scope-zip', 'source')), ['main.tex', 'refs.bib']);
  // A source with a symbolic link is refused as a whole, before any copy.
  const linked = await mkdtemp(join(f.root, 'linked-'));
  await writeFile(join(linked, 'a.txt'), 'first');
  await symlink('/etc/hosts', join(linked, 'b.txt'));
  await assert.rejects(() => run('import_path', {args: {sourcePath: linked, scope: 'scope-linked'}}), code('unsafe_path'));
  assert.deepEqual(await list('scope-linked'), []);

  // 4. Resource files are copied under their own names. A refused batch —
  //    a name that is taken, twice the same name, or a size past a limit —
  //    leaves none of the files it had already written.
  const first = await filesIn(f.root, {'one.txt': 'one'});
  const second = await filesIn(f.root, {'two.txt': 'two and', 'one.txt': 'one again'});
  const one = [join(first, 'one.txt')], both = [join(first, 'one.txt'), join(second, 'two.txt')];
  const resources: Listed = json(await run('import_files', {args: {scope: 'scope-files', subpath: 'source', destinationDirectory: 'figures', sourcePaths: both}}));
  assert.deepEqual(resources.files.map(file => [file.relativePath, file.byteSize, file.sha256]), [
    ['figures/one.txt', 3, sha256(Buffer.from('one'))], ['figures/two.txt', 7, sha256(Buffer.from('two and'))],
  ]);
  // `two.txt` is written before `one.txt` is found to be taken.
  await run('workspace', {action: 'writeText', args: {scope: 'scope-taken', relativePath: 'figures/one.txt', content: 'kept'}});
  await assert.rejects(() => run('import_files', {
    args: {scope: 'scope-taken', destinationDirectory: 'figures', sourcePaths: [join(second, 'two.txt'), join(second, 'one.txt')]},
  }), code('file_conflict'));
  assert.deepEqual(await list('scope-taken'), ['figures', 'figures/one.txt']);
  await assert.rejects(() => run('import_files', {args: {scope: 'scope-twice', sourcePaths: [join(first, 'one.txt'), join(second, 'one.txt')]}}), code('file_conflict'));
  assert.deepEqual(await list('scope-twice'), []);
  // Ten bytes together pass a limit of ten; one more does not.
  await run('import_files', {args: {scope: 'scope-total-ok', sourcePaths: both, maxTotalBytes: 10}});
  await assert.rejects(() => run('import_files', {args: {scope: 'scope-total', sourcePaths: [join(second, 'two.txt'), ...both], maxTotalBytes: 10}}), code('file_too_large'));
  assert.deepEqual(await list('scope-total'), []);
  await assert.rejects(() => run('import_files', {args: {scope: 'scope-single', sourcePaths: [join(second, 'two.txt')], maxFileBytes: 5}}), code('file_too_large'));
  await assert.rejects(() => run('import_files', {args: {scope: 'scope-single', sourcePaths: [join(second, 'two.txt')], maxFileBytes: 0}}), code('invalid_input'));
  await assert.rejects(() => run('import_files', {args: {scope: 'scope-single', sourcePaths: [], destinationDirectory: '../out'}}), code('invalid_input'));
  await symlink('/etc/hosts', join(second, 'linked.txt'));
  await assert.rejects(() => run('import_files', {args: {scope: 'scope-single', sourcePaths: [join(second, 'linked.txt')]}}), code('unsafe_path'));
  // A plugin failure after the import keeps the files, as any operation's
  // file writes do; its SQL alone rolls back.
  await assert.rejects(() => run('import_then_fail', {args: {scope: 'scope-kept', sourcePaths: one}}), code('sample_forced_rollback', 'rolledBack'));
  assert.deepEqual(await list('scope-kept'), ['one.txt']);

  await rm(linked, {recursive: true, force: true});
});

test('Core external files refuse size limits that are not sizes or pass the import ceiling', async t => {
  const f = await fixture(t);
  await writePackage(join(f.packages, 'sample-part'), 'sample-part', [], {
    participants: ['core.external-files'], backend: BACKEND, statements: {}, operations: OPERATIONS,
  });
  const app = await start(t, f, 15_000);
  let requests = 0;
  const run = (operation: string, args: Args) => app.run(operation, args, `limit-${++requests}`, 'sample-part');
  const large = await filesIn(f.root, {'big.bin': 'x'.repeat(1024)});
  await assert.rejects(() => run('import_files', {args: {scope: 'scope-limits', sourcePaths: [join(large, 'big.bin')], maxFileBytes: 1023}}), code('file_too_large'));
  await assert.rejects(() => run('import_files', {args: {scope: 'scope-limits', sourcePaths: [join(large, 'big.bin')], maxTotalBytes: 512 * 1024 * 1024 + 1}}), code('invalid_input'));
  await assert.rejects(() => run('import_files', {args: {scope: 'scope-limits', sourcePaths: [join(large, 'big.bin')], maxTotalBytes: 'many'}}), code('invalid_input'));
});
