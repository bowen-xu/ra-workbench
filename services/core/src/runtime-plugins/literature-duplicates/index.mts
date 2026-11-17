// Three original fixed duplicate-review ports. Domain policy remains in the selected Native host.
import type {DuplicateCandidate,DuplicateDecisionRequestV1,MergeOperation} from '@research-assistant/workbench-backend-sdk/duplicate-review';
export * as commands from './commands.mts';
export {executeDecision,DecisionSqlStateSerde} from './execute.mts';
export type {DecisionSqlState} from './execute.mts';
export {DuplicateResources} from './resources.mts';
export type ReviewRequest={kind:'Candidates'}|{kind:'History'}|{kind:'Decide';request:DuplicateDecisionRequestV1};
export type ReviewResult={kind:'Candidates';items:readonly DuplicateCandidate[]}|{kind:'History';items:readonly MergeOperation[]}|{kind:'Decided'};
