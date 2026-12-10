import assert from 'node:assert/strict';
import {mkdtemp, mkdir, readFile, rm, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {test} from 'node:test';
import {ConfigReadError, decodeDocument, readUserDocument} from '../../src/agent/config.mts';
import {read, setEnabled} from '../../src/agent/config/skills.mts';

test('TOML integer tokens preserve schema and byte-budget types through the public JSON codec', () => {
  const value = decodeDocument('schema_version=1\n[instructions]\nmax_bytes=2048\nfallback_filenames=["TEAM.md"]\n[profiles.note]\ntext="Synthetic profile"\nmax_bytes=0x1000\n');
  assert.equal(value.schema_version, 1);
  assert.deepEqual(value.instructions, {max_bytes: 2048n, fallback_filenames: ['TEAM.md']});
  assert.deepEqual(value.profiles.note, {text: 'Synthetic profile', max_bytes: 4096n});
  // The typed decode preserves precision; readUserDocument separately enforces the byte budget.
  assert.equal(decodeDocument('schema_version=1\n[instructions]\nmax_bytes=9007199254740993\n').instructions.max_bytes, 9007199254740993n);
});

test('integer-shaped TOML floats do not become integers at finite configuration fields', () => {
  for (const source of ['schema_version=1.0', 'schema_version=1e0', 'schema_version=1\n[instructions]\nmax_bytes=2048.0', 'schema_version=1\n[profiles.note]\ntext="Synthetic"\nmax_bytes=4e3']) {
    assert.throws(() => decodeDocument(source), cause => cause instanceof ConfigReadError && cause.kind === 'Invalid');
  }
});

test('invalid TOML grammar, integer domains and date values fail without quoting source content', () => {
  for (const source of ['schema_version=-1', 'schema_version=4294967296', 'schema_version=1\n[instructions]\nmax_bytes=9223372036854775808', 'schema_version=1\n[instructions]\nmax_bytes=-9223372036854775809', 'schema_version=1\n[profiles.note]\ntext=1979-05-27', 'schema_version=1\n[profiles.note]\ntext="\\x41"', 'schema_version=1\nschema_version=1', 'schema_version="Synthetic private fixture"']) {
    assert.throws(() => decodeDocument(source), cause => cause instanceof ConfigReadError && cause.kind === 'Invalid' && cause.message === 'configuration schema or setting is invalid');
  }
});

test('real skill policy edits preserve configuration bytes, revisions and disable/enable behavior', async t => {
  const root = await mkdtemp(fileURLToPath(new URL('../../../../.tmp/config-toml-', import.meta.url)));
  t.after(() => rm(root, {recursive: true, force: true}));
  await mkdir(join(root, 'agent'));
  const file = join(root, 'agent/config.toml'), sourceId = '.agents/skills/generate-source-portrait/SKILL.md';
  const original = '# Synthetic retained comment\nschema_version = 1\n\n[instructions]\nmax_bytes = 2048 # keep budget\nfallback_filenames = ["TEAM.md"]\n';
  await writeFile(file, original);
  const before = await readUserDocument(root); assert.ok(before);
  await setEnabled(root, sourceId, false);
  assert.equal((await read(root)).enabled(sourceId), false);
  const disabled = await readUserDocument(root); assert.ok(disabled); assert.notEqual(disabled[1], before[1]);
  assert.deepEqual(disabled[0].instructions, before[0].instructions);
  assert.ok((await readFile(file, 'utf8')).startsWith(original));
  await setEnabled(root, sourceId, false);
  assert.equal((await readUserDocument(root))?.[1], disabled[1]);
  await setEnabled(root, sourceId, true);
  assert.equal((await read(root)).enabled(sourceId), true);
  assert.ok((await readFile(file, 'utf8')).startsWith(original));
  await writeFile(file, 'schema_version=1\n[instructions]\nmax_bytes=9007199254740993\n');
  await assert.rejects(readUserDocument(root), cause => cause instanceof ConfigReadError && cause.kind === 'Invalid');
});
