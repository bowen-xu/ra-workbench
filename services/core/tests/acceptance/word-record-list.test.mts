/** Explicit candidate-package acceptance only. This is not normal installation:
 * run after the parent freezes an isolated Core with only its admission gate
 * bypassed; the checked-in production gate/capability remain closed. */
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createWordProfile, openWordRuntime, seedWordSource, removeWordProfile, type Encoding} from './word-record-list-fixture.mts';
import {verifyWordData, verifyUtf8Priority, verifyInputBeforeSql, retainForCold, type Comparison} from './word-record-list-cases.mts';

const candidate = process.env.RA_WORD_LIST_CANDIDATE_PACKAGE, scenario = process.env.RA_WORD_LIST_SCENARIO;
assert.ok(scenario, 'RA_WORD_LIST_SCENARIO must name the plugin-owned domain JSON fixture');
assert.ok(candidate, 'RA_WORD_LIST_CANDIDATE_PACKAGE must name the isolated explicit-declaration package');

for (const encoding of ['UTF-8', 'UTF-16le', 'UTF-16be'] as const satisfies readonly Encoding[]) test(`actual word-list package and frozen historical list on one ${encoding} AppStore, then cold reopen`, async () => {
  const profile = await createWordProfile(candidate, scenario, encoding), reports: Comparison[] = [];
  let runtime: Awaited<ReturnType<typeof openWordRuntime>> | undefined;
  let cleanupConfirmed = false;
  try {
    runtime = await openWordRuntime(profile); await seedWordSource(profile, runtime);
    reports.push(await verifyInputBeforeSql(runtime));
    reports.push(...await verifyWordData(runtime, encoding === 'UTF-8'));
    if (encoding === 'UTF-8') reports.push(await verifyUtf8Priority(runtime));
    await retainForCold(runtime);
    const beforeKey = runtime.packageKey, before = await runtime.old(); assert.equal(before.length, 1); assert.deepEqual(await runtime.next(), before);
    await runtime.close(); runtime = undefined;
    runtime = await openWordRuntime(profile);
    assert.equal(runtime.packageKey, beforeKey);
    assert.deepEqual(await runtime.old(), before); assert.deepEqual(await runtime.next(), before);
    reports.push({name: 'normal close/cold reopen, same package/store/no reseed', equivalent: true});
    console.info(JSON.stringify({encoding, status: reports.every(item => item.equivalent) ? 'equivalent_with_limits' : 'compatibility_difference',
      internalCandidateAdmissionOnly: true, actualStore: true, actualPackage: true, packageKey: runtime.packageKey, historicalOracle: true, reports,
      limits: ['No normal installation/capability publication or Electron/GUI acceptance.',
        'Generic route may acquire BEGIN/policy before backend input validation; only the frozen historical command preflight is tested here. Reader preflight has separate plugin-owned tests.',
        'Explicit file budgets may precede later UTF8/SQL faults; no above-budget first-error equivalence claim.']}));
    assert.ok(reports.every(item => item.equivalent), 'old/new code or message differs; retain observations and keep the production gate closed');
  } finally {
    if (runtime) {await runtime.close(); cleanupConfirmed = true;}
    if (cleanupConfirmed) {await removeWordProfile(profile); console.info(JSON.stringify({encoding, profileRemovedAfterPhysicalClose: true, profileRoot: profile.root}));}
    else console.info(JSON.stringify({retainedProfile: profile.root, cleanupUnconfirmed: true}));
  }
});
