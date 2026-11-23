import assert from 'node:assert/strict';
import {mkdtemp, readFile, realpath, rm, stat, symlink, writeFile} from 'node:fs/promises';
import {constants} from 'node:fs';
import {join} from 'node:path';
import test from 'node:test';
import {Directory} from '../../src/agent/instructions/directory.mts';
import {InstructionReadError} from '../../src/agent/instructions.mts';
import {LeaseError} from '../../src/agent/workspace.mts';
import * as storage from '../../src/agent/workspace/storage.mts';
const unix = process.platform === 'darwin' || process.platform === 'linux';
const options = {skip: !unix, timeout: 5_000};
const leaseError = (code: LeaseError['code']) => (error: unknown) => error instanceof LeaseError && error.code === code;
async function fixture(run: (root: string, directory: Directory) => Promise<void>) {
  const root = await realpath(await mkdtemp(join(process.cwd(), '.tmp/workspace-storage-')));
  try {await using directory = await Directory.root(root); await run(root, directory);}
  finally {await rm(root, {recursive: true, force: true});}
}

test('original workspace createFile retains 0600/0700 modes and exact bytes', options, async () => {
  await fixture(async (root, directory) => {
    for (const executable of [false, true]) {
      const name = executable ? 'executable' : 'plain', mode = executable ? 0o700 : 0o600;
      await using file = await storage.createFile(directory, name, Buffer.from([0, 0xff, 10]), executable);
      assert.equal(Number((await file.stat()).mode) & 0o777, mode & ~process.umask());
      assert.deepEqual(await readFile(join(root, name)), Buffer.from([0, 0xff, 10]));
      await assert.rejects(storage.createFile(directory, name, Buffer.from('replacement'), false), leaseError('Conflict'));
      assert.deepEqual(await readFile(join(root, name)), Buffer.from([0, 0xff, 10]));
    }
  });
});

test('original workspace directories remain private and existing directories conflict', options, async () => {
  await fixture(async (root, directory) => {
    await using child = await storage.createDirectory(directory, 'private');
    assert.equal((await stat(join(root, 'private'))).mode & 0o777, 0o700 & ~process.umask());
    await assert.rejects(storage.createDirectory(directory, 'private'), leaseError('Conflict'));
    assert.ok((await child.identity())[1] > 0n);
  });
});

test('workspace openAt and createFile retain no-follow and never overwrite a linked target', options, async () => {
  await fixture(async (root, directory) => {
    await writeFile(join(root, 'target'), 'unchanged');
    await symlink('target', join(root, 'linked'));
    assert.throws(() => storage.openAt(directory, 'linked', constants.O_RDONLY | constants.O_NOFOLLOW | storage.cloexec(), 0), {code: 'ELOOP'});
    await assert.rejects(storage.createFile(directory, 'linked', Buffer.from('replacement'), false), leaseError('Conflict'));
    await assert.rejects(storage.readFile(directory, 'linked', 128n), leaseError('Invalid'));
    assert.equal(await readFile(join(root, 'target'), 'utf8'), 'unchanged');
  });
});

test('workspace traversal writes and bounded reads keep original missing and budget contracts', options, async () => {
  await fixture(async (_root, directory) => {
    await storage.writePath(directory, 'nested/child/plain', Buffer.from('body'), false);
    await using child = await directory.child('nested/child');
    assert.equal(Buffer.from(await storage.readFile(child, 'plain', 4n)).toString(), 'body');
    const bytes = await storage.readPath(directory, 'nested/child/plain', 4n);
    assert.ok(bytes);
    assert.equal(Buffer.from(bytes).toString(), 'body');
    await assert.rejects(storage.readPath(directory, 'nested/child/plain', 3n), leaseError('Budget'));
    assert.equal(await storage.readPath(directory, 'missing/plain', 4n), null);
    await assert.rejects(storage.readFile(directory, 'missing', 4n), leaseError('Incomplete'));
  });
});

test('workspace enumeration preserves raw Buffer names and original budget errors', options, async () => {
  await fixture(async (root, directory) => {
    await using child = await storage.createDirectory(directory, '名前');
    await writeFile(join(root, 'file'), 'body');
    await symlink('名前', join(root, 'link'));
    assert.deepEqual(await storage.entries(directory, {value: 3}), [[Buffer.from('file'), 'File'], [Buffer.from('link'), 'Other'], [Buffer.from('名前'), 'Directory']]);
    await assert.rejects(storage.entries(directory, {value: 2}), leaseError('Budget'));
    await storage.sameChild(directory, Buffer.from('名前'), child);
  });
});

test('LeaseError maps original InstructionReadError variants through the actual kind producer', () => {
  assert.equal(LeaseError.from(new InstructionReadError('Budget')).code, 'Budget');
  assert.equal(LeaseError.from(new InstructionReadError('InvalidScope')).code, 'Invalid');
  assert.equal(LeaseError.from(new InstructionReadError('Unavailable')).code, 'Unavailable');
  const existing = new LeaseError('Conflict');
  assert.equal(LeaseError.from(existing), existing);
});
