/** Original catalog.rs same-account credential refresh test and Source helper. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {CatalogAccountCredentials} from '../../../../src/ai/agent-configuration/catalog.mts';
import {AuthenticationError} from '../../../../src/agent/authentication/index.mts';
import type {ChatGptCredentialSource, ChatGptLease} from '../../../../src/agent/authentication/index.mts';
import type {WatchValue} from '../../../../src/runtime/watch-value.mts';
import {syntheticLeaseForAccount} from '../../agent/authentication-contracts-original/fixture.mts';

class Source implements ChatGptCredentialSource {
  changed = false; readonly epochs: WatchValue<string>[] = [];
  async acquire(): Promise<ChatGptLease> {const [lease, epoch] = syntheticLeaseForAccount(this.changed ? 'catalog-account-b' : 'catalog-account-a'); this.epochs.push(epoch); return lease;}
}
test('prepared_catalog_credentials_refresh_only_within_the_same_account', async () => {
  const source = new Source(), scope = (await source.acquire()).scopeId(), bound = new CatalogAccountCredentials(source, scope);
  assert.equal((await bound.acquire()).scopeId(), scope); source.changed = true;
  await assert.rejects(bound.acquire(), error => error instanceof AuthenticationError && error.kind === 'Revoked');
});
