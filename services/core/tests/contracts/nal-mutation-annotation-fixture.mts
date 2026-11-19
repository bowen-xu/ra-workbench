import type {TestContext} from 'node:test';
import {fixture as base} from './nal-merge-import-fixture.mts';
import {DatabaseGuard} from '../../src/data-interface/database.mts';
import {MutationResources} from '../../src/runtime-plugins/literature-nal-mutation/resources.mts';
import {loadComplete} from '../../src/runtime-plugins/literature-nal-bootstrap/state-load.mts';
import {readOnConnection} from '../../src/data-interface/plugin-resources.mts';
import type {Connection} from '../../src/storage/connection.mts';
import {BootstrapInputV1Serde, BootstrapPreparationV1Serde, type BootstrapInputV1, type BootstrapPreparationV1, type BootstrapProbePreparationV1, type BootstrapIdentitiesV1} from '@research-assistant/workbench-backend-sdk/nal-bootstrap';
import {NalMutationSerde, NalMutationPrepareInputSerde, NalMutationPreparationSerde, type NalMutation, type NalMutationPlan, type NalMutationPrepareInput, type NalMutationPreparation} from '@research-assistant/workbench-backend-sdk/nal-mutation';

/** Column-compatible synthetic tables and explicit finite Native plans, not deployed-schema or plugin-policy acceptance. */
export async function fixture(t: TestContext, seed?: (db: Connection) => Promise<void>) {
  const f = await base(t);
  await f.db.exec(`
CREATE TABLE bibliographic_items(id TEXT PRIMARY KEY,title TEXT,archived_at TEXT,trashed_at TEXT);
CREATE TABLE note_pages(id TEXT PRIMARY KEY,title TEXT,parent_page_id TEXT,position INTEGER,status TEXT,is_favorite INTEGER,revision INTEGER,schema_version INTEGER,created_at TEXT,updated_at TEXT,trashed_at TEXT);
CREATE TABLE note_blocks(id TEXT PRIMARY KEY,scope_kind TEXT,page_id TEXT,parent_block_id TEXT,position INTEGER,block_type TEXT,props_json TEXT,content_json TEXT,plain_text TEXT,schema_version INTEGER,revision INTEGER,status TEXT,is_favorite INTEGER,created_at TEXT,updated_at TEXT);
`);
  if (seed) await seed(f.db);
  const resources = await MutationResources.load(f.catalog, {packageKey: f.key, manifest: {id: 'literature_library'}});
  const probes: BootstrapProbePreparationV1 = {concepts: [], termKeys: [], statementCount: 0n, representationRenderVersion: 'concept-identity-v1', semanticNamespace: 'accepted_concepts', semanticSpace: {state: 'available', value: null}, earliestUnavailable: null, terminal: null};
  const identities: BootstrapIdentitiesV1 = {concepts: [], generationId: null, statementIds: []};
  const source = await resources.bootstrap().captureSource(f.db), captured = await resources.bootstrap().captureProbesIn(f.db, source, probes, identities);
  const input: BootstrapInputV1 = {source: captured.source, facts: captured.facts, probes, identities};
  const loaded = await loadComplete(resources.bootstrap().stateResources(), (_phase, resource, policy, codecs) => readOnConnection(f.db, resource, {id: resource.grant().id, version: resource.grant().version, arguments: []}, policy, codecs));
  const plan: BootstrapPreparationV1 = {concepts: [], import: {kind: 'prepared', membership: null, tagged: null, collections: [], linkedPredicate: null, typePredicates: [], relatedFieldProbe: null, subfieldPredicate: null, linkedStatements: [], relationStatements: [], membershipStatements: [], assignmentStatements: []}, repair: {kind: 'prepared', relation: null, rewrites: []}, cleanup: {kind: 'skipped'}, finalProjection: {kind: 'prepared', rawState: {...loaded.raw, revision: loaded.raw.revision + 2n}, rules: []}, terminal: null};
  BootstrapInputV1Serde.decode(BootstrapInputV1Serde.encode(input)); BootstrapPreparationV1Serde.decode(BootstrapPreparationV1Serde.encode(plan));
  await f.db.exec('COMMIT');
  let recoveries = 0; const guard = new DatabaseGuard(f.db, undefined, () => {}, Promise.resolve());
  t.mock.method(guard, 'requireRecovery', () => {recoveries++;}); t.after(() => guard.close());
  function mutation(original: NalMutation, action: NalMutationPlan) {
    const request: NalMutationPrepareInput = {bootstrap: input, mutationJson: new TextDecoder().decode(NalMutationSerde.encode(original))};
    const prepared: NalMutationPreparation = {bootstrap: plan, decision: {kind: 'prepared', mutation: action}, ruleProjection: []};
    NalMutationPrepareInputSerde.decode(NalMutationPrepareInputSerde.encode(request)); NalMutationPreparationSerde.decode(NalMutationPreparationSerde.encode(prepared));
    return {request, prepared};
  }
  return {...f, resources, captured, input, plan, guard, mutation, recoveries: () => recoveries};
}
