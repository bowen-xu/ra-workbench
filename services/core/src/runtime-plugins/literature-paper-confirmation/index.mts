// Original literature_paper_confirmation/mod.rs. SDK contracts have one public producer.
import type {PaperConfirmationInputV1, PaperConfirmationDecisionV1} from '@research-assistant/workbench-backend-sdk/paper-confirmation/wire';
import type {UnitInputV1, UnitDecisionV1} from '@research-assistant/workbench-backend-sdk/paper-confirmation/unit';
import type {AiOverviewConfirmationResult, AiPaperReviewConfirmationResult} from '@research-assistant/workbench-backend-sdk/paper-confirmation/contracts';
import {AiError} from '../../ai/error.mts';
import {Flow} from '../../ai/structured-resource-validation/flow.mts';
import type {ConfirmProgress, UndoProgress} from './paper.mts';
export {Flow}; export {ConfirmationRepository} from './repository.mts'; export {ConfirmationResources} from './resources.mts';
export interface ConfirmationPolicy<P> {decide(input: PaperConfirmationInputV1): PaperConfirmationDecisionV1; explicitSettlement(): boolean; completeModule(): void;}
export class ConfirmationState {confirm: ConfirmProgress | null = null; undo: UndoProgress | null = null;}
export type ConfirmationResult = {kind: 'overview'; value: AiOverviewConfirmationResult} | {kind: 'paper'; value: AiPaperReviewConfirmationResult};
export function mismatch<P>(): Flow<AiError, P> {return Flow.original(new AiError('TemporaryUnavailable'));}
export function unitPolicy<P>(policy: ConfirmationPolicy<P>, scope: string, input: UnitInputV1): UnitDecisionV1 {const decision = policy.decide({kind: 'unit', scopeKey: scope, input}); if (decision.kind !== 'unit') throw mismatch<P>(); return decision.decision;}
