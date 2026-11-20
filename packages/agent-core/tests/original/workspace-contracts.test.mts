// Complete original tests/workspace.rs at c54f796. Source-only; no filesystem mocks.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {decodeJsonValue, encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {MAX_FILE_BYTES, MAX_FILES, WorkspaceError, WorkspaceManifestSerde, checkSource, compare, validateFiles, validateManifest, validatePath,
  type SourceVersion, type WorkspaceFile, type WorkspaceManifest} from '../../src/workspace.mts';
import {uuid} from './projection-fixture.mts';
import {object, type Owned} from './contracts-original-fixture.mts';
function file(path: string, hash: string, bytes: bigint): Owned<WorkspaceFile> {return {path, version: {sha256: hash.repeat(64), byte_size: bytes, executable: false}};}
function source(): Owned<SourceVersion> {return {resource_id: 'manuscript:one/main.tex', revision: 'disk:original', editor: {session_id: uuid(4), revision: uuid(5)}};}
function baseline(): Owned<WorkspaceManifest> {
  return {schema_version: 1, identity: {lease_id: uuid(1), conversation_id: uuid(2), turn_id: uuid(3), environment_id: 'manuscript:one'}, files: [
    {file: file('main.tex', 'a', 3n), source: source()},
    {file: file('old.tex', 'b', 4n), source: {resource_id: 'manuscript:one/old.tex', revision: 'disk:old', editor: null}},
  ]};
}
const error = (code: WorkspaceError['code']) => (cause: unknown): boolean => cause instanceof WorkspaceError && cause.code === code;
test('inventory_is_sorted_and_keeps_original_and_working_revisions_separate', () => {
  const manifest = baseline(), initial = manifest.files.map(entry => structuredClone(entry.file));
  assert.equal(compare(manifest, initial).length, 0);
  const changes = compare(manifest, [file('new.tex', 'c', 7n), file('main.tex', 'd', 8n)]);
  assert.deepEqual(changes.map(change => change.path), ['main.tex', 'new.tex', 'old.tex']);
  assert.deepEqual(changes.map(change => change.kind), ['modified', 'added', 'deleted']);
  assert.equal(changes[0]?.before?.sha256, 'a'.repeat(64));
  assert.equal(changes[0]?.source?.revision, 'disk:original');
  assert.ok(changes[0]?.source?.editor !== null && changes[0]?.source?.editor !== undefined);
  assert.ok(changes[1]?.before === null && changes[1]?.source === null);
  assert.equal(changes[2]?.after, null);
  const modeOnly = initial;
  const first = modeOnly[0]; assert.ok(first !== undefined); first.version.executable = true;
  assert.equal(compare(manifest, modeOnly).length, 1);
});
test('current_source_and_editor_identity_must_match_before_accepting', () => {
  const changes = compare(baseline(), [file('new.tex', 'c', 7n), file('main.tex', 'd', 8n)]);
  const [modified, added, deleted] = changes; assert.ok(modified !== undefined && added !== undefined && deleted !== undefined);
  checkSource(modified, source());
  assert.throws(() => checkSource(modified, null), error('Conflict'));
  let changed = source(); changed.revision = 'disk:new';
  assert.throws(() => checkSource(modified, changed), error('Conflict'));
  changed = source(); assert.ok(changed.editor !== null); changed.editor.revision = uuid(8);
  assert.throws(() => checkSource(modified, changed), error('Conflict'));
  changed = source(); changed.editor = null;
  assert.throws(() => checkSource(modified, changed), error('Conflict'));
  checkSource(added, null);
  assert.throws(() => checkSource(added, source()), error('Conflict'));
  assert.throws(() => checkSource(deleted, null), error('Conflict'));
});
test('manifest_wire_preserves_editor_baseline_and_rejects_unknown_or_ambiguous_input', () => {
  const manifest = baseline(), encoded = decodeJsonValue(WorkspaceManifestSerde.encode(manifest)), decoded = WorkspaceManifestSerde.decode(encodeJsonValue(encoded));
  assert.deepEqual(decoded, manifest); validateManifest(decoded);
  const forged = {...object(encoded), root: '/tmp'};
  assert.throws(() => WorkspaceManifestSerde.decode(encodeJsonValue(forged)));
  let invalid = structuredClone(manifest); assert.ok(invalid.files[0] !== undefined); invalid.files.push(structuredClone(invalid.files[0]));
  assert.throws(() => validateManifest(invalid), error('Invalid'));
  invalid = structuredClone(manifest); invalid.schema_version = 2;
  assert.throws(() => validateManifest(invalid), error('Invalid'));
  invalid = manifest; const first = invalid.files[0]; assert.ok(first !== undefined && first.source.editor !== null); first.source.editor.session_id = uuid(0);
  assert.throws(() => validateManifest(invalid), error('Invalid'));
});
test('portable_paths_reject_escapes_control_metadata_and_file_directory_collisions', () => {
  for (const path of ['main.tex', 'sections/讨论.tex']) validatePath(path);
  for (const path of ['', '/main.tex', 'a//b', 'a/./b', '../a', 'a/../b', 'a\\b', 'C:/a', 'a/', 'a\0b', '.git/config', '.agents/skills/review/SKILL.md', 'A/.Git/config', 'aux.tex', 'COM1', 'a.', 'a ', 'a?b']) assert.throws(() => validatePath(path), `accepted ${JSON.stringify(path)}`);
  assert.throws(() => validateFiles([file('a', 'a', 0n), file('a-foo', 'a', 0n), file('a/b', 'a', 0n)]), error('Invalid'));
  assert.throws(() => validateFiles([file('one', 'a', 0n), file('one', 'b', 0n)]), error('Invalid'));
});
test('byte_and_file_limits_are_checked_without_loading_file_contents', () => {
  const one = file('a', 'a', MAX_FILE_BYTES); validateFiles([one]); one.version.byte_size++;
  assert.throws(() => validateFiles([one]), error('Budget'));
  const two: [ReturnType<typeof file>, ReturnType<typeof file>] = [file('a', 'a', MAX_FILE_BYTES), file('b', 'b', MAX_FILE_BYTES)]; validateFiles(two);
  const three = [structuredClone(two[0]), structuredClone(two[1]), file('c', 'c', 1n)];
  assert.throws(() => validateFiles(three), error('Budget'));
  const many = Array.from({length: MAX_FILES + 1}, (_, index) => file(`f${index}`, 'a', 0n));
  assert.throws(() => validateFiles(many), error('Budget'));
  assert.doesNotThrow(() => validateFiles(many.slice(0, MAX_FILES)));
  assert.throws(() => validateFiles([file('a', 'z', 1n)]), error('Invalid'));
});
