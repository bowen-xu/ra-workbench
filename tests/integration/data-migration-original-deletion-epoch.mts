// Direct port: deletion/tests/epoch.rs. Check epochs before preparation or replay.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {CatalogDataFailure, CatalogError, ConversationDeletionError} from '@research-assistant/agent-core/conversation';
import {randomUUID} from 'node:crypto';
import {DeletionFixture,acceptOtherStream,benchmarkSnapshot} from './data-migration-original-deletion-fixture.mts';
import {totalChanges} from './data-migration-original-journal-recovery-fixture.mts';
test('deletion_epoch_rejects_before_pending_projection_replay_or_preparation',async()=>{
 const f=await DeletionFixture.create(),request=f.request();await acceptOtherStream(f.db);const before=await benchmarkSnapshot(f.db);assert.ok(before.accepted.position>before.materialized);const changes=await f.db.raw.run(totalChanges);await assert.rejects(f.catalog().deleteInEpoch(request,randomUUID()),error=>{assert.ok(error instanceof ConversationDeletionError);assert.equal(error.kind,'Data');const cause=error.cause;assert.ok(cause instanceof CatalogDataFailure);assert.equal(cause.kind,'Conflict');assert.equal(cause.diagnostic.phase,'delete-epoch');assert.equal(cause.diagnostic.safeCause,'data_epoch_changed');assert.equal(cause.diagnostic.operationId,request.request_id);assert.equal(cause.diagnostic.epoch,before.accepted.epoch);return true;});assert.deepEqual(await benchmarkSnapshot(f.db),before);assert.equal(await f.db.raw.run(totalChanges),changes);assert.deepEqual(await f.counts(),[2,0,0,0]);await f.close();
});
test('deletion_epoch_checks_even_existing_receipts_and_nil_never_falls_back',async()=>{
 const f=await DeletionFixture.create(),request=f.request(),epoch=(await benchmarkSnapshot(f.db)).accepted.epoch,catalog=f.catalog(),first=await catalog.deleteInEpoch(request,epoch),proof=await f.db.deletionStatus(request),changes=await f.db.raw.run(totalChanges);await assert.rejects(catalog.deleteInEpoch(request,randomUUID()),error=>error instanceof ConversationDeletionError&&error.kind==='Data'&&error.cause instanceof CatalogDataFailure&&error.cause.kind==='Conflict');await assert.rejects(catalog.deleteInEpoch(request,'00000000-0000-0000-0000-000000000000'),error=>error instanceof ConversationDeletionError&&error.kind==='Catalog'&&error.cause instanceof CatalogError&&error.cause.code==='InvalidInput');assert.deepEqual(await catalog.deleteInEpoch(request,epoch),first);assert.deepEqual(await f.db.deletionStatus(request),proof);assert.equal(await f.db.raw.run(totalChanges),changes);await f.close();
});
