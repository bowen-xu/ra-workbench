// Original reading_submission/materialize.rs, c54f796: ordered materialization in caller-owned SQL.
import {assembleContextText, ContextIdentity} from '@research-assistant/agent-core/context';
import type {ModelIdentity} from '@research-assistant/agent-core/protocol';
import type {SubmissionInput, SubmissionRecord} from '@research-assistant/agent-core/submission';
import type {AppStore} from '../../storage/index.mts';
import type {Connection} from '../../storage/connection.mts';
import * as agentPreview from '../../ai/paper-context/agent-preview.mts';
import {Flow} from '../../ai/structured-resource-validation/flow.mts';
import type {PaperContextReader, ReadingNeed} from '../reading-context.mts';
import {insertInWithImages} from '../repository/submissions.mts';
import {freezeApplication, validateMentions} from '../skills/injection.mts';
import {freezeGrants} from '../skills/steering.mts';
import {freeze} from '../config/profile-snapshot.mts';
import {ProfileKind} from '../config/profiles.mts';
import {freezeRemoteCompaction, intoPatch} from '../config.mts';
import {Error, checkBinding, previewError, submissionError, type PrepareRequest} from '../reading-submission.mts';
export type Model = readonly [ModelIdentity, string | null, string | null];
export async function materializeWithReader(tx: Connection, store: AppStore, request: PrepareRequest, model: Model, reader: PaperContextReader): Promise<SubmissionRecord> {
  try {await checkBinding(tx, request.conversationId, request.paperId); return await materializeAfterBinding(tx, store, request, model, reader);} catch (cause) {if (cause instanceof Flow) throw cause; throw Flow.original(cause);}
}
async function materializeAfterBinding(tx: Connection, store: AppStore, request: PrepareRequest, model: Model, reader: PaperContextReader): Promise<SubmissionRecord> {
  const [identity, reasoningEffort, serviceTier] = model;
  const snapshotRequest: agentPreview.Request = {paperId: request.paperId, snapshotId: request.paperContextSnapshotId, expectedContextHash: request.expectedContextHash};
  let preview; try {preview = await reader.preview(tx, snapshotRequest);} catch (cause) {throw cause instanceof Flow ? cause.mapError(previewError) : Flow.original(previewError(cause));}
  let context; try {context = [...agentPreview.submissionContextFromPreview(preview)];} catch (cause) {throw previewError(cause);}
  if (request.retrieval !== null) try {context.push(await reader.retrieval(tx, store.retrievalTraceSource(), request.retrieval, request.paperId, request.paperContextSnapshotId));} catch (cause) {throw cause instanceof Flow ? cause.mapError(previewError) : Flow.original(previewError(cause));}
  // Original second preview is deliberate: images share exactly the selected immutable snapshot.
  try {preview = await reader.preview(tx, snapshotRequest);} catch (cause) {throw cause instanceof Flow ? cause.mapError(previewError) : Flow.original(previewError(cause));}
  let images; try {images = await agentPreview.submissionImagesFromPreview(preview, tx, store, null);} catch (cause) {throw previewError(cause);}
  if (context.length === 0 && images.length === 0) throw new Error('InvalidInput');
  try {assembleContextText(ContextIdentity.new('reading', request.paperId, request.expectedContextHash), request.requestId, context);} catch {throw new Error('InvalidInput');}
  let skills, skillInstructions; try {[skills, skillInstructions] = await freezeApplication(store.agentConfigurationDirectory(), request.text, request.userInput);} catch {throw new Error('Unavailable');}
  try {await validateMentions(store, tx, request.userInput, context);} catch (cause) {throw submissionError(cause);}
  let instructions, instructionConfigs; try {[instructions, instructionConfigs] = await freeze(store.agentConfigurationDirectory(), ProfileKind.Reading, 'paper:' + request.paperId, [request.sessionConfig === null ? null : intoPatch(request.sessionConfig), request.turnConfig === null ? null : intoPatch(request.turnConfig)]);} catch {throw new Error('Unavailable');}
  let remoteCompactionV2; try {remoteCompactionV2 = await freezeRemoteCompaction(store.agentConfigurationDirectory(), identity);} catch {throw new Error('Unavailable');}
  const input: SubmissionInput = {remoteCompactionV2, userInput: request.userInput, skillInstructions, text: request.text, model: identity, reasoningEffort, serviceTier, context, instructions, instructionConfigs, skills};
  let record; try {record = await insertInWithImages(tx, request.conversationId, request.requestId, input, images);} catch (cause) {throw submissionError(cause);}
  try {await freezeGrants(tx, store, record);} catch {throw new Error('Unavailable');}
  let scope; try {scope = await tx.get('select paper_id,paper_context_snapshot_id,context_hash from agent_paper_submission_scopes where conversation_id=?1 and request_id=?2', [request.conversationId, request.requestId]);} catch {throw new Error('Unavailable');}
  if (scope !== undefined) {
    if (scope.paper_id !== request.paperId || scope.paper_context_snapshot_id !== request.paperContextSnapshotId || scope.context_hash !== request.expectedContextHash) throw new Error('Conflict');
  } else try {await tx.run('insert into agent_paper_submission_scopes(conversation_id,request_id,turn_id,paper_id,paper_context_snapshot_id,context_hash) values(?1,?2,?3,?4,?5,?6)', [request.conversationId, request.requestId, record.turn_id, request.paperId, request.paperContextSnapshotId, request.expectedContextHash]);} catch {throw new Error('Unavailable');}
  return record;
}
// materialize_in is cfg(test) in the original; its original assertions remain in the later test pass.

// Same Core bindings used by the original in-module regression tests.
export {materializeAfterBinding};
