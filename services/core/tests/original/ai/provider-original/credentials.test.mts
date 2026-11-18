/** Complete six original credential_tests.rs cases, exclusively temporary data. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {chmod, mkdtemp, open, readFile, readdir, rm, symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {JsonCredentialStore, CredentialSummarySerde} from '../../../../src/ai/credential.mts';
import {AiError} from '../../../../src/ai/error.mts';
import {decodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {object} from './fixture.mts';

async function testDirectory() {
  const directory = await mkdtemp(join(tmpdir(), 'research-assistant-credential-'));
  return {directory, credentialPath: () => join(directory, 'credentials.json'), close: () => rm(directory, {recursive: true, force: true})};
}
async function writePrivate(path: string, bytes: Uint8Array): Promise<void> {
  const file = await open(path, 'wx', process.platform === 'win32' ? undefined : 0o600);
  try {await file.writeFile(bytes); await file.sync();} finally {await file.close();}
}

test('set_resolve_replace_and_delete_never_return_the_secret_in_summaries', async t => {
  const directory = await testDirectory(); t.after(() => directory.close());
  const store = JsonCredentialStore.fromPath(directory.credentialPath()), initial = await store.summary('deepseek'); assert.equal(initial.configured, false);
  const first = await store.set('deepseek', 'test-secret-one'); assert.equal(first.maskedValue, '••••-one');
  assert.ok(!new TextDecoder().decode(CredentialSummarySerde.encode(first)).includes('test-secret-one'));
  assert.equal((await store.resolve('deepseek')).expose(), 'test-secret-one');
  await store.set('deepseek', 'test-secret-two'); assert.equal((await store.resolve('deepseek')).expose(), 'test-secret-two');
  const deleted = await store.delete('deepseek'); assert.equal(deleted.configured, false);
  await assert.rejects(store.resolve('deepseek'), error => error instanceof AiError && error.kind === 'CredentialMissing');
});
test('replacement_preserves_unknown_non_secret_extensions', async t => {
  const directory = await testDirectory(); t.after(() => directory.close()); const path = directory.credentialPath();
  await writePrivate(path, Buffer.from(`{
          "schemaVersion": 1,
          "providers": {
            "deepseek": {"apiKey": "old-secret", "accountLabel": "lab"}
          },
          "ownerExtension": {"version": 2}
        }`));
  await JsonCredentialStore.fromPath(path).set('deepseek', 'replacement-secret');
  const value = object(decodeJsonValue(await readFile(path)));
  assert.equal(object(object(value.providers).deepseek).accountLabel, 'lab'); assert.equal(object(value.ownerExtension).version, 2n);
});
test('explicit_development_store_reads_legacy_provider_sections_without_rewriting', async t => {
  for (const keyName of ['api-key', 'api_key', 'apiKey']) {
    const directory = await testDirectory(); t.after(() => directory.close()); const path = directory.credentialPath();
    const original = Buffer.from(`{
              "MinerU": {"api-key": "unrelated-secret"},
              "DeepSeek": {"${keyName}": "deepseek-test-secret"},
              "QWen": {"api-key": "qwen-test-secret", "openai-compatible-url": "https://example.test/v1"}
            }`);
    await writePrivate(path, original); const store = JsonCredentialStore.fromExplicitDevelopmentPath(path);
    const deepseek = await store.summary('deepseek'), qwen = await store.summary('qwen-embedding');
    assert.equal(deepseek.configured, true); assert.equal(qwen.configured, true); assert.equal((await store.resolve('deepseek')).expose(), 'deepseek-test-secret');
    await assert.rejects(store.set('deepseek', 'replacement-secret'), error => error instanceof AiError && error.kind === 'CredentialInvalid');
    assert.deepEqual(await readFile(path), original);
  }
});
test('invalid_document_is_rejected_without_rewriting_original_bytes', async t => {
  const directory = await testDirectory(); t.after(() => directory.close()); const path = directory.credentialPath(), original = Buffer.from('{"schemaVersion":2,"providers":{}}');
  await writePrivate(path, original); const store = JsonCredentialStore.fromPath(path);
  await assert.rejects(store.set('deepseek', 'replacement-secret'), error => error instanceof AiError && error.kind === 'CredentialInvalid');
  assert.deepEqual(await readFile(path), original);
});
test('unsafe_permissions_and_symlinks_are_rejected', {skip: process.platform === 'win32'}, async t => {
  const directory = await testDirectory(); t.after(() => directory.close()); const path = directory.credentialPath();
  const bytes = Buffer.from('{"schemaVersion":1,"providers":{"deepseek":{"apiKey":"test-secret"}}}');
  await writePrivate(path, bytes); await chmod(path, 0o644); const store = JsonCredentialStore.fromPath(path);
  await assert.rejects(store.summary('deepseek'), error => error instanceof AiError && error.kind === 'CredentialPermissions');
  await rm(path); const target = join(directory.directory, 'target.json'); await writePrivate(target, bytes); await symlink(target, path);
  await assert.rejects(store.summary('deepseek'), error => error instanceof AiError && error.kind === 'CredentialFileType');
});
test('writes_leave_no_temporary_credential_files', async t => {
  const directory = await testDirectory(); t.after(() => directory.close()); const store = JsonCredentialStore.fromPath(directory.credentialPath());
  await store.set('qwen-embedding', 'embedding-test-secret'); assert.deepEqual(await readdir(directory.directory), ['credentials.json']);
});
