// Original literature_claims/mod.rs. Original manual claim transactions and standalone link publication.
import type {Claim,EvidenceLink} from '@research-assistant/workbench-backend-sdk/evidence';
import type {ClaimDraft,NewEvidenceDraft,EvidenceLinkDraft,EvidenceWriteInputV1} from '@research-assistant/workbench-backend-sdk/evidence-write';
import type {Connection} from '../../storage/connection.mts';
import {OwnedTransaction, BoundaryError, settleWith, confirmWith, type Outcome} from '../../hbs-storage/boundary.mts';
import {Flow} from '../../ai/structured-resource-validation/flow.mts';
import {NativeHostError} from '../native/diagnostics.mts';
import {NativeProfile} from '../native/profile.mts';
import {ClaimsError} from './error.mts';
import {LinkProgress, linkEvidenceIn, claimFrom, saveClaimIn} from './repository.mts';
import type {ClaimsSql} from './resources.mts';
export * as commands from './commands.mts';
export {ClaimsError, EvidenceWriteDiagnostic} from './error.mts';
export {claimFrom, saveClaimIn} from './repository.mts';
export {ClaimsSql} from './resources.mts';
export interface ClaimsPolicy {validate(input: EvidenceWriteInputV1): void}
export type ClaimsRequest = {kind: 'save'; draft: ClaimDraft} | {kind: 'link'; draft: EvidenceLinkDraft} | {kind: 'create'; claim: ClaimDraft; evidence: NewEvidenceDraft};
export type ClaimsResult = {kind: 'claim'; claim: Claim} | {kind: 'link'; link: EvidenceLink};
export async function execute(sql: ClaimsSql, policy: ClaimsPolicy, db: Connection, request: ClaimsRequest): Promise<ClaimsResult> {switch (request.kind) {case 'save': return {kind: 'claim', claim: await saveClaimFrom(sql, policy, true, db, request.draft)}; case 'create': return {kind: 'claim', claim: await createClaimFrom(sql, policy, true, db, request.claim, request.evidence)}; case 'link': return {kind: 'link', link: await linkEvidenceFrom(sql, policy, true, db, request.draft)};}}
export function saveClaimFrom(sql: ClaimsSql, policy: ClaimsPolicy, explicit: boolean, db: Connection, draft: ClaimDraft): Promise<Claim> {return claimTransaction(sql, policy, explicit, db, draft, null);}
export function createClaimFrom(sql: ClaimsSql, policy: ClaimsPolicy, explicit: boolean, db: Connection, claim: ClaimDraft, evidence: NewEvidenceDraft): Promise<Claim> {return claimTransaction(sql, policy, explicit, db, claim, evidence);}
async function claimTransaction(sql: ClaimsSql, policy: ClaimsPolicy, explicit: boolean, db: Connection, draft: ClaimDraft, evidence: NewEvidenceDraft | null): Promise<Claim> {
  const identity = {value: draft.id}; let tx; try {tx = await OwnedTransaction.begin(db);} catch (cause) {throw new ClaimsError('Database', cause as Error);} let id: string;
  try {
    let result: {Ok: string} | {Err: ClaimsError};
    try {const claim = await saveClaimIn(sql, policy, db, draft, identity); if (evidence !== null) await linkEvidenceIn(sql, policy, new LinkProgress(), db, {claimId: claim.id, anchorId: evidence.anchorId, stance: evidence.stance, rationale: evidence.rationale}); result = {Ok: claim.id};}
    catch (cause) {if (!(cause instanceof ClaimsError)) throw cause; result = {Err: cause};}
    try {id = await settle(db, tx, result, explicit);} catch (cause) {if (!(cause instanceof ClaimsError)) throw cause; if (cause.kind === 'Need') throw cause; if (explicit && identity.value !== null) throw new ClaimsError('Identified', {id: identity.value, cause}); throw cause;}
  } finally {await tx[Symbol.asyncDispose]();}
  try {return await claimFrom(sql, db, id);} catch (cause) {if (!(cause instanceof ClaimsError)) throw cause; throw explicit ? new ClaimsError('Readback', {id, cause}) : cause;}
}
export async function linkEvidenceFrom(sql: ClaimsSql, policy: ClaimsPolicy, explicit: boolean, db: Connection, draft: EvidenceLinkDraft): Promise<EvidenceLink> {
  const progress = new LinkProgress(); try {return await linkEvidenceIn(sql, policy, progress, db, draft);} catch (cause) {if (!(cause instanceof ClaimsError)) throw cause; if (!explicit) throw cause; if (progress.returned) throw new ClaimsError('Readback', {id: progress.id, cause}); if (progress.attempted) throw new ClaimsError('StatementFailure', cause); throw cause;}
}
async function settle<T>(db: Connection, tx: OwnedTransaction, result: {Ok: T} | {Err: ClaimsError}, explicit: boolean): Promise<T> {
  const outcome: Outcome<T, Flow<ClaimsError, EvidenceWriteInputV1>> = 'Ok' in result ? {ok: true, value: result.Ok} : {ok: false, error: result.Err.kind === 'Need' ? Flow.need(result.Err.detail as EvidenceWriteInputV1) : Flow.original(result.Err)};
  const technical = (message: string) => new ClaimsError('Technical', NativeHostError.forProfile(NativeProfile.NoteTraceDecision, 'storage_error', message));
  const settled = await settleWith(tx, outcome, 'write', explicit, true, cause => new ClaimsError('Database', cause as Error), technical);
  try {return confirmWith(db, settled, explicit, technical);} catch (cause) {if (!(cause instanceof BoundaryError)) throw cause; if (cause.kind === 'pause') throw new ClaimsError('Need', cause.pause.need()); throw explicit ? new ClaimsError('Settled', cause.failure) : cause.failure.failure.error;}
}
