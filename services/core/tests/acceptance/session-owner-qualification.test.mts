/** A provider declaration alone is insufficient to qualify a session owner. The
 * independently built package must migrate and actually confirm the persisted scope.
 * Run emitted JavaScript with RA_SESSION_COMBINED_PACKAGE; no model is contacted. */
import assert from 'node:assert/strict';
import {cp, rm, writeFile} from 'node:fs/promises';
import {isAbsolute, join} from 'node:path';
import {test} from 'node:test';
import {isJsonObject} from '@research-assistant/workbench-backend-sdk/json-wire';
import {SessionKindFailure} from '../../src/agent/session-kinds.mts';
import {PluginDataError} from '../../src/plugin-data/errors.mts';
import {PluginDataService} from '../../src/plugin-data/service.mts';
import {RuntimePluginCatalog} from '../../src/runtime-plugins/index.mts';
import {fixture, open, resolution, seed, sha256, soleKind, wire} from './session-owner-qualification-fixture.mts';

const unavailable = (cause: unknown): boolean => cause instanceof SessionKindFailure && cause.kind === 'unavailable';

/** Test-only lifetime join: the Web qualification runs while this actual schema,
 * store and backend remain open. It owns no connection guard or operation slot. */
async function holdForWeb(): Promise<void> {
  if (process.env.RA_SESSION_QUALIFICATION_HOLD_STDIN !== '1' || process.stdin.readableEnded) return;
  await new Promise<void>((resolve, reject) => {
    const finish = (cause?: Error): void => {
      clearTimeout(deadline);
      process.stdin.off('end', ended);
      process.stdin.off('error', failed);
      process.stdin.pause();
      if (cause === undefined) resolve(); else reject(cause);
    };
    const ended = (): void => finish();
    const failed = (cause: Error): void => finish(cause);
    const deadline = setTimeout(() => finish(new Error('session_owner_qualification_hold_timeout')), 180_000);
    process.stdin.once('end', ended);
    process.stdin.once('error', failed);
    process.stdin.resume();
  });
}

test('the same real v3 package migrates, confirms its actual session scope, and resolves the persisted binding', async t => {
  const f = await fixture(t), h = await open(f), {owner, kind} = soleKind(h.data);
  assert.equal(h.selection.complete, true);
  assert.deepEqual(h.store.sessionKindInventory(), {complete: h.selection.complete, conflicts: h.kinds.conflicts});
  assert.deepEqual(h.kinds.conflicts, []);
  const schema = h.store.pluginSchema(owner.pluginId);
  assert.equal(schema?.kind, 'ready', schema?.kind === 'refused' ? schema.error.code : 'schema missing');
  assert.equal(h.store.pluginDataPackageKey(owner.pluginId), owner.packageKey);
  const providers = h.store.sessionKinds();
  assert.ok(providers !== null);
  assert.equal(providers.provider(kind)?.packageKey, owner.packageKey);
  const identities = await seed(h.store, kind);
  const scope = {...identities, submission: null};
  // This invokes the package's declared operation through this actual data service,
  // which starts its verified backend and serves its statements over the real worker.
  await providers.check(kind, scope);
  const actual = await resolution(h.store, identities.conversationId);
  assert.deepEqual(actual, {kind, resourceId: identities.resourceId, status: 'provider',
    provider: {pluginId: owner.pluginId, packageKey: owner.packageKey}});

  // The operation really judges the resource: a missing manuscript is unbound.
  await assert.rejects(providers.check(kind, {...scope, resourceId: 'missing-synthetic-manuscript'}),
    cause => cause instanceof SessionKindFailure && cause.kind === 'unbound');

  const reportPath = process.env.RA_SESSION_QUALIFICATION_REPORT;
  if (reportPath !== undefined) {
    assert.ok(isAbsolute(reportPath), 'RA_SESSION_QUALIFICATION_REPORT must be absolute');
    const package_ = h.selection.listing.packages[0];
    assert.ok(package_ !== undefined && isJsonObject(package_.manifest) && typeof package_.manifest.entry === 'string');
    const manifest = await h.catalog.resource(owner.packageKey, 'manifest.json');
    const entry = await h.catalog.resource(owner.packageKey, package_.manifest.entry);
    // Written only after actual schema, scope and resolution evidence above. This is
    // test evidence, not a product readiness API or a schema claim by the selector.
    await writeFile(reportPath, JSON.stringify({schemaVersion: 1, coreProcessId: process.pid, pluginId: owner.pluginId, packageKey: owner.packageKey,
      kind, ...identities, schemaReady: true, scopeChecked: true, resolution: wire(actual), discovery: wire(h.selection),
      packageRoot: join(f.packages, 'owner'), manifestSha256: sha256(manifest.bytes), entrySha256: sha256(entry.bytes)}, null, 2), {flag: 'wx'});
  }
  await holdForWeb();
});

test('the real provider scope operation refuses a store that never prepared that plugin schema', async t => {
  const f = await fixture(t), h = await open(f, {migrate: false}), {owner, kind} = soleKind(h.data);
  assert.equal(h.store.pluginSchema(owner.pluginId), undefined);
  const providers = h.store.sessionKinds();
  assert.ok(providers !== null);
  const identities = await seed(h.store, kind), scope = {...identities, submission: null};
  await assert.rejects(providers.check(kind, scope), unavailable);
  const provider = providers.provider(kind);
  assert.ok(provider !== null);
  await assert.rejects(h.service.run({packageKey: owner.packageKey, capability: provider.check.capability,
    operation: provider.check.operation, payload: scope}),
  cause => cause instanceof PluginDataError && cause.code === 'plugin_data_not_migrated' && cause.outcome === 'notStarted');
  // The observer intentionally does not check schema. Its provider status alone must
  // never be reported as successful qualification; the real check above refused it.
  assert.deepEqual(await resolution(h.store, identities.conversationId), {
    kind, resourceId: identities.resourceId, status: 'provider', provider: {pluginId: owner.pluginId, packageKey: owner.packageKey},
  });
});

test('actual duplicate package discovery removes the conflicted session owner', async t => {
  const f = await fixture(t);
  // Two complete, unchanged copies are actually discovered; no claimant or runner is fabricated.
  await cp(f.packageRoot, join(f.packages, 'second-owner'), {recursive: true});
  const h = await open(f);
  assert.equal(h.selection.listing.packages.length, 2);
  const owner = h.data[0];
  assert.ok(owner !== undefined);
  const declared = owner.submissionKinds.find(item => item.kind === 'manuscript') ?? owner.submissionKinds[0];
  assert.ok(declared !== undefined);
  assert.ok(h.kinds.conflicts.includes(declared.kind));
  assert.equal(h.store.sessionKinds()?.provider(declared.kind) ?? null, null);
  const identities = await seed(h.store, declared.kind);
  assert.deepEqual(await resolution(h.store, identities.conversationId), {
    kind: declared.kind, resourceId: identities.resourceId, status: 'conflict', provider: null,
  });
});

test('an actually unreadable enabled managed package leaves session ownership unknown', async t => {
  const f = await fixture(t), managed = join(f.root, 'managed');
  let packageKey: string, pluginId: string, kind: string, backend: string;
  {
    await using catalog = new RuntimePluginCatalog(null);
    await catalog.attachManagedRoot(managed);
    const installed = await catalog.installManagedPlugin(f.packageRoot, (await catalog.managedPlugins()).revision);
    assert.ok(isJsonObject(installed.manifest) && typeof installed.manifest.id === 'string');
    packageKey = installed.packageKey; pluginId = installed.manifest.id;
    await catalog.setManagedPlugin(pluginId, true, false, (await catalog.managedPlugins()).revision);
  }
  // Installation does not alter the installing catalog's frozen startup selection.
  // Reopen and discover the healthy managed package before asking for its declaration.
  {
    await using catalog = new RuntimePluginCatalog(null);
    await catalog.attachManagedRoot(managed);
    const healthy = await catalog.discoverSelection();
    assert.equal(healthy.complete, true);
    assert.equal(healthy.listing.packages.length, 1);
    assert.equal(healthy.listing.packages[0]?.packageKey, packageKey);
    const service = new PluginDataService(catalog);
    const declaration = await service.declaration(packageKey);
    assert.ok(declaration !== undefined && declaration.backend !== undefined);
    const selected = soleKind([declaration]);
    assert.equal(declaration.packageKey, packageKey);
    assert.equal(declaration.pluginId, pluginId);
    kind = selected.kind; backend = declaration.backend;
    await service.shutdown();
  }
  // Damage only the disposable managed copy after its real install and selection;
  // the selected original package and user-managed plugins remain untouched.
  await rm(join(managed, 'packages', packageKey, backend));
  const catalog = new RuntimePluginCatalog(null);
  await catalog.attachManagedRoot(managed);
  const h = await open(f, {catalog});
  assert.equal(h.selection.complete, false);
  assert.equal(h.selection.listing.packages.length, 0);
  assert.equal(h.store.sessionKinds(), null);
  assert.equal(h.store.pluginDataPackageKey(pluginId), null);
  const identities = await seed(h.store, kind);
  assert.deepEqual(await resolution(h.store, identities.conversationId), {
    kind, resourceId: identities.resourceId, status: 'unknown', provider: null,
  });
});
