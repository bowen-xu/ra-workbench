import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {fstatSync} from 'node:fs';
import {chmod, mkdir, mkdtemp, readFile, realpath, rename, rm, stat, symlink, unlink, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import test from 'node:test';
import {Directory, readBoundedFile} from '../../src/agent/instructions/directory.mts';
import {InstructionReadError} from '../../src/agent/instructions.mts';

const unix = process.platform === 'darwin' || process.platform === 'linux';
const options = {skip: !unix, timeout: 5_000};
async function fixture(run: (root: string) => Promise<void>) {
  const root = await realpath(await mkdtemp(join(process.cwd(), '.tmp/directory-boundary-')));
  try { await run(root); } finally { await rm(root, {recursive: true, force: true}); }
}
const instructionError = (kind: InstructionReadError['kind']) => (error: unknown) =>
  error instanceof InstructionReadError && error.kind === kind;

test('openNew preserves original system-document 0600 mode, exclusivity and no-follow boundary', options, async () => {
  await fixture(async root => {
    await using directory = await Directory.root(root);
    await using created = await directory.openNew('created', 0o600);
    assert.equal(Number((await created.stat()).mode) & 0o777, 0o600 & ~process.umask());
    await assert.rejects(directory.openNew('created', 0o777), {code: 'EEXIST'});
    assert.equal(Number((await created.stat()).mode) & 0o777, 0o600 & ~process.umask());
    await writeFile(join(root, 'target'), 'unchanged');
    await symlink('target', join(root, 'link'));
    await assert.rejects(directory.openNew('link'), {code: 'EEXIST'});
    assert.equal(await readFile(join(root, 'target'), 'utf8'), 'unchanged');
  });
});

test('openLock supplies creation mode while retaining existing permissions and rejecting symlinks', options, async () => {
  await fixture(async root => {
    await using directory = await Directory.root(root);
    await using created = await directory.openLock('lock', 0o600);
    assert.equal(Number((await created.stat()).mode) & 0o777, 0o600 & ~process.umask());
    await chmod(join(root, 'lock'), 0o640);
    await using reopened = await directory.openLock('lock', 0o600);
    assert.equal(Number((await reopened.stat()).mode) & 0o777, 0o640);
    await symlink('lock', join(root, 'alias'));
    await assert.rejects(directory.openLock('alias'), {code: 'ELOOP'});
  });
});

// Original instructions/tests.rs::links_in_source_or_scope_cannot_import_outside_instructions.
test('links in source or scope cannot import outside instructions', options, async () => {
  await fixture(async root => {
    await mkdir(join(root, 'scope'));
    await mkdir(join(root, 'outside'));
    await writeFile(join(root, 'outside/AGENTS.md'), 'outside');
    await symlink('../outside', join(root, 'scope/linked'));
    await symlink('../outside/AGENTS.md', join(root, 'scope/AGENTS.md'));
    await using directory = await Directory.root(join(root, 'scope'));
    await assert.rejects(directory.child('linked'), instructionError('InvalidScope'));
    await assert.rejects(directory.optionalChild('linked'), instructionError('InvalidScope'));
    await assert.rejects(Directory.root(join(root, 'scope/linked')), instructionError('InvalidScope'));
    await assert.rejects(directory.file('AGENTS.md'), instructionError('InvalidScope'));
  });
});

// Original instructions/tests.rs::pinned_directory_does_not_follow_a_replacement_path.
test('pinned directory does not follow a replacement path', options, async () => {
  await fixture(async root => {
    await mkdir(join(root, 'scope'));
    await writeFile(join(root, 'scope/AGENTS.md'), 'authorized');
    await mkdir(join(root, 'outside'));
    await writeFile(join(root, 'outside/AGENTS.md'), 'outside');
    await using parent = await Directory.root(root);
    await using directory = await parent.child('scope');
    const originalIdentity = await directory.identity();
    await rename(join(root, 'scope'), join(root, 'moved'));
    await symlink('outside', join(root, 'scope'));
    await using file = await directory.file('AGENTS.md');
    assert.ok(file);
    assert.equal((await readBoundedFile(file, 100)).toString('utf8'), 'authorized');
    assert.deepEqual(await directory.identity(), originalIdentity);
  });
});

// Original instructions/tests.rs::file_replacement_with_symlink_is_rejected_and_fifo_is_not_read.
test('file replacement with symlink is rejected and FIFO is not read', options, async () => {
  await fixture(async root => {
    await using directory = await Directory.root(root);
    await symlink('missing', join(root, 'AGENTS.md'));
    await assert.rejects(directory.file('AGENTS.md'), instructionError('InvalidScope'));
    await unlink(join(root, 'AGENTS.md'));
    execFileSync('mkfifo', ['-m', '600', join(root, 'AGENTS.md')]);
    assert.equal(await directory.file('AGENTS.md'), null);
    await assert.rejects(directory.configFile('AGENTS.md'), instructionError('InvalidScope'));
  });
});

test('directory enumeration preserves raw names, no-follow classification and all-entry budget', options, async () => {
  await fixture(async root => {
    // APFS rejects invalid UTF-8 names with EPERM; Linux additionally exercises arbitrary OsString bytes.
    const rawName = process.platform === 'darwin' ? Buffer.from('名前') : Buffer.from([0xff, 0xfe]);
    await mkdir(Buffer.concat([Buffer.from(root + '/'), rawName]));
    await mkdir(join(root, 'ascii'));
    await writeFile(join(root, 'unrelated'), 'file');
    await symlink('ascii', join(root, 'alias'));
    await using directory = await Directory.root(root);
    const budget = {value: 4};
    const entries = await directory.entriesNoFollow(budget);
    assert.equal(budget.value, 0);
    assert.deepEqual(entries, [
      [Buffer.from('alias'), 'Other'], [Buffer.from('ascii'), 'Directory'],
      [Buffer.from('unrelated'), 'File'], [rawName, 'Directory'],
    ]);
    assert.deepEqual(await directory.childDirectories({value: 4}), [Buffer.from('ascii'), rawName]);
    await using child = await directory.child(rawName);
    assert.ok((await child.identity())[1] > 0n);
    await assert.rejects(directory.childDirectories({value: 3}), instructionError('Budget'));
    assert.equal(await directory.optionalChild(Buffer.from('missing')), null);
  });
});

test('missing files remain optional and nonregular config files retain InvalidScope', options, async () => {
  await fixture(async root => {
    await using directory = await Directory.root(root);
    assert.equal(await directory.file('missing'), null);
    assert.equal(await directory.configFile('missing'), null);
    await mkdir(join(root, 'not-file'));
    assert.equal(await directory.file('not-file'), null);
    await assert.rejects(directory.configFile('not-file'), instructionError('InvalidScope'));
    await assert.rejects(Directory.root(root + '/..'), instructionError('InvalidScope'));
  });
});

test('interior NUL names cannot select a truncated file or create a different file', options, async () => {
  await fixture(async root => {
    await writeFile(join(root, 'existing'), 'keep');
    await using directory = await Directory.root(root);
    await assert.rejects(directory.file('existing\0suffix'), instructionError('Unavailable'));
    await assert.rejects(directory.openNew('created\0suffix'), instructionError('Unavailable'));
    await assert.rejects(directory.openLock('created\0suffix'), instructionError('Unavailable'));
    await assert.rejects(directory.child(Buffer.from('existing\0suffix')), instructionError('Unavailable'));
    await assert.rejects(directory.presentNoFollow('existing\0suffix'), instructionError('Unavailable'));
    await assert.rejects(directory.rename('existing\0suffix', 'moved'), instructionError('Unavailable'));
    assert.equal(await readFile(join(root, 'existing'), 'utf8'), 'keep');
    await assert.rejects(stat(join(root, 'created')), {code: 'ENOENT'});
    await assert.rejects(stat(join(root, 'moved')), {code: 'ENOENT'});
  });
});

test('directory and file owners close actual descriptors exactly once', options, async () => {
  await fixture(async root => {
    const directory = await Directory.root(root), descriptor = directory.fileDescriptor();
    const file = await directory.openNew('created'), fileDescriptor = file.fd;
    await file.close();
    await file.close();
    assert.throws(() => fstatSync(fileDescriptor), {code: 'EBADF'});
    await directory.close();
    await directory.close();
    assert.throws(() => fstatSync(descriptor), {code: 'EBADF'});
  });
});
