import assert from 'node:assert/strict';
import type {SemanticNamespace, StoredVectorMetadata} from '@research-assistant/semantic-engine-api';
import type {ReconciliationCounts, ReconciliationGeneration, ReconciliationRecord, ReconciliationSummary} from '@research-assistant/workbench-backend-sdk/semantic-index';
import {IndexInputV1Serde, IndexDecisionV1Serde, type IndexInputV1, type IndexDecisionV1} from '@research-assistant/workbench-backend-sdk/semantic-index/rules';
import {CancellationSignal} from '../../../../src/ai/provider/cancellation.mts';
import {SemanticIndexError} from '../../../../src/ai/knowledge-contracts.mts';
import type {IndexHost} from '../../../../src/runtime-plugins/literature-index/host.mts';
import {Error as IndexError} from '../../../../src/runtime-plugins/literature-index/failure.mts';
import {reconcile} from '../../../../src/runtime-plugins/literature-index/reconciler.mts';

function unused(): never {assert.fail('unexpected index host operation');}

/** Authored finite replies and physical observations; the production reconciler owns execution. */
export class ReconciliationHost implements IndexHost {
  readonly deleted: string[] = [];
  readonly completed: {record: ReconciliationRecord; version: bigint; norm: number}[] = [];
  readonly repaired: ReconciliationRecord[] = [];
  readonly finalized: {status: string; counts: ReconciliationCounts; error: string | null}[] = [];
  readonly observed: IndexInputV1[] = [];
  prepareJob = unused;
  loadAndMarkRunning = unused;
  ready = unused;
  interrupt = unused;
  constructor(readonly targets: readonly ReconciliationGeneration[], readonly metadata: readonly StoredVectorMetadata[],
    readonly reply: (input: IndexInputV1) => IndexDecisionV1) {}
  errorCode(): string {return 'synthetic_index_failure';}
  isCanceled(cause: unknown): boolean {return cause instanceof IndexError && cause.kind === 'Original' && cause.detail instanceof SemanticIndexError && cause.detail.kind === 'Canceled';}
  async decide(input: IndexInputV1): Promise<IndexDecisionV1> {
    const decoded = IndexInputV1Serde.decode(IndexInputV1Serde.encode(input));
    assert.deepEqual(decoded, input); this.observed.push(input);
    const decision = this.reply(decoded);
    return IndexDecisionV1Serde.decode(IndexDecisionV1Serde.encode(decision));
  }
  async open(_relative: string, _namespace: SemanticNamespace, _dimension: bigint) {
    return {ensureReady: unused, upsert: unused, contains: unused, search: unused,
      listMetadata: async () => this.metadata,
      delete: async (id: string) => {this.deleted.push(id); return 1n;}};
  }
  async reconciliationTargets(): Promise<readonly ReconciliationGeneration[]> {return this.targets;}
  async completeWrite(record: ReconciliationRecord, version: bigint, norm: number): Promise<void> {this.completed.push({record, version, norm});}
  async repairMissing(record: ReconciliationRecord): Promise<void> {this.repaired.push(record);}
  async finalize(id: string, status: string, counts: ReconciliationCounts, error: string | null): Promise<ReconciliationSummary> {
    this.finalized.push({status, counts: {...counts}, error});
    return {runId: id, status, checkedCount: counts.checked, missingCount: counts.missing, orphanCount: counts.orphan,
      repairedCount: counts.repaired, errorCode: error, startedAt: 'synthetic', finishedAt: 'synthetic'};
  }
}

/** Original private receipt assertions exercise their actual public production caller. */
export async function confirmReconciledReceipt(stored: StoredVectorMetadata | undefined, expectedHash: string, version: bigint, norm: bigint): Promise<void> {
  const record: ReconciliationRecord = {recordId: 'record', representationId: 'representation', lanceRowId: 'row', inputSha256: expectedHash, status: 'running'};
  const host = new ReconciliationHost([{namespace: 'accepted_concepts', relativeDatabasePath: 'synthetic', dimension: 1n, records: [record]}],
    stored === undefined ? [] : [stored], () => ({kind: 'reconcile', action: {kind: 'complete', dataset_version: version, vector_norm_bits: Number(norm)}}));
  await reconcile(host, 'run', new CancellationSignal());
  assert.equal(host.completed.length, 1);
  assert.equal(host.completed[0]?.version, version);
}
