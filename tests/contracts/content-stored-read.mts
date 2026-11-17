import assert from 'node:assert/strict';
import {mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {StoredObjectRead, StoredObjectReadError} from '../../services/core/src/content/stored-read.mts';

const temporary = fileURLToPath(new URL('../../.tmp/stages-3/', import.meta.url));
const bytes = Buffer.from([0, 255, 42, 0, 17]);

async function fixture(run: (directory: string, root: string, file: string) => Promise<void>): Promise<void> {
  await mkdir(temporary, {recursive: true});
  const directory = await mkdtemp(path.join(temporary, 'stored-read-'));
  const root = path.join(directory, 'objects');
  const file = path.join(root, 'nested/object.bin');
  try {
    await mkdir(path.dirname(file), {recursive: true});
    await writeFile(file, bytes);
    await run(directory, root, file);
  } finally {
    await rm(directory, {recursive: true, force: true});
  }
}

function failure(kind: StoredObjectReadError['kind']): (error: unknown) => boolean {
  return error => error instanceof StoredObjectReadError && error.kind === kind;
}

// All cases in original resolves_original_path_cases_and_reads_without_a_connection.
test('original owned path reads exact bytes without retaining a database or caller strings', async () => {
  await fixture(async (_directory, root, file) => {
    const read = await StoredObjectRead.resolve(root, './nested/object.bin');
    assert.deepEqual(await read.read(), bytes);
    const compatibility = await StoredObjectRead.resolve(root, 'nested/object.bin');
    assert.equal(compatibility.intoLegacyPath(), await realpath(file));
  });
});

test('original lexical path rejection precedes root lookup', async () => {
  await fixture(async (directory, _root, file) => {
    const absent = path.join(directory, 'absent');
    for (const relative of ['../outside.bin', 'nested/../../outside.bin', file]) {
      await assert.rejects(StoredObjectRead.resolve(absent, relative), failure('unsafe_path'));
    }
  });
});

test('original missing root, missing object and directory failures remain distinct', async () => {
  await fixture(async (directory, root) => {
    await assert.rejects(StoredObjectRead.resolve(path.join(directory, 'absent'), 'object.bin'), error => {
      assert.ok(error instanceof StoredObjectReadError);
      assert.equal(error.kind, 'io');
      assert.ok(error.cause instanceof Error && 'code' in error.cause);
      assert.equal(error.cause.code, 'ENOENT');
      return true;
    });
    await assert.rejects(StoredObjectRead.resolve(root, 'absent.bin'), failure('missing_file'));
    await assert.rejects(StoredObjectRead.resolve(root, 'nested'), failure('unsafe_path'));
  });
});

test('original internal file, directory and root links retain canonical containment',
  {skip: process.platform === 'win32'}, async () => {
    await fixture(async (directory, root, file) => {
      await symlink(file, path.join(root, 'internal-link'));
      await symlink(path.join(root, 'nested'), path.join(root, 'nested-link'));
      const rootLink = path.join(directory, 'root-link');
      await symlink(root, rootLink);
      for (const [base, relative] of [[root, 'internal-link'], [root, 'nested-link/object.bin'],
        [rootLink, 'nested/object.bin']] as const) {
        const resolved = await StoredObjectRead.resolve(base, relative);
        assert.deepEqual(await resolved.read(), bytes);
      }
      const outside = path.join(directory, 'outside.bin');
      await writeFile(outside, 'outside');
      await symlink(outside, path.join(root, 'outside-link'));
      await assert.rejects(StoredObjectRead.resolve(root, 'outside-link'), failure('unsafe_path'));
      // Canonical sibling names beginning with the root's text are still outside.
      const sibling = root + '-sibling';
      await mkdir(sibling);
      await writeFile(path.join(sibling, 'object.bin'), 'outside');
      await symlink(path.join(sibling, 'object.bin'), path.join(root, 'sibling-link'));
      await assert.rejects(StoredObjectRead.resolve(root, 'sibling-link'), failure('unsafe_path'));
    });
  });

test('original late ENOENT remains an I/O error after resolution', async () => {
  await fixture(async (_directory, root, file) => {
    const resolved = await StoredObjectRead.resolve(root, 'nested/object.bin');
    await rm(file);
    await assert.rejects(resolved.read(), {code: 'ENOENT'});
  });
});

test('TypeScript preserves the original consuming ownership and host path interpretation', async () => {
  await fixture(async (_directory, root) => {
    const resolved = await StoredObjectRead.resolve(root, 'nested/object.bin');
    assert.deepEqual(await resolved.read(), bytes);
    await assert.rejects(resolved.read(), /STORED_OBJECT_READ_ALREADY_CONSUMED/u);
    const compatibility = await StoredObjectRead.resolve(root, 'nested/object.bin');
    assert.equal(await readFile(compatibility.intoLegacyPath()).then(value => value.equals(bytes)), true);
    assert.throws(() => compatibility.intoLegacyPath(), /STORED_OBJECT_READ_ALREADY_CONSUMED/u);
    const literal = '..literal-中文.bin';
    await writeFile(path.join(root, literal), bytes);
    assert.deepEqual(await (await StoredObjectRead.resolve(root, literal)).read(), bytes);
    await assert.rejects(StoredObjectRead.resolve(root, 'bad\0path'), failure('io'));
    if (process.platform !== 'win32') {
      for (const name of ['back\\slash.bin', 'C:relative.bin']) {
        await writeFile(path.join(root, name), bytes);
        assert.deepEqual(await (await StoredObjectRead.resolve(root, name)).read(), bytes);
      }
    }
  });
});
