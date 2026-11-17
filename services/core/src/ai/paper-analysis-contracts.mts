// Original core/ai/paper_analysis_contracts.rs, Workbench c54f796.
export * from './paper-analysis-contracts.wire.mts';
export type {PaperTemplateRef} from '@research-assistant/workbench-backend-sdk/candidate-contracts';
export type {PaperAnalysisAttempt, PaperAnalysisMessage, PaperAnalysisMessageKind, PaperAnalysisTurn, PaperAnalysisWorkflow} from '@research-assistant/workbench-backend-sdk/analysis-history/contracts';
export interface AttemptSuccess {readonly aiRunId: string; readonly candidateId: string; readonly inputHash: string | null; readonly outputHash: string | null; readonly inputTokens: bigint | null; readonly outputTokens: bigint | null}
