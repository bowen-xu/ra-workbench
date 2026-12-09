// Original literature_analysis/error.rs. Original SQL/Core causes remain with their actual owner.
import type {AnalysisWorkflowError} from '@research-assistant/workbench-backend-sdk/analysis-workflow';
import {AnalysisSupportError} from '../../ai/analysis-support.mts';
import {AiError} from '../../ai/error.mts';
export class AnalysisError extends Error {
  constructor(readonly kind: 'Database' | 'InvalidInput' | 'TemporaryUnavailable' | 'Core', readonly original?: Error | string | AnalysisSupportError) {super(kind === 'TemporaryUnavailable' ? 'analysis temporarily unavailable' : original instanceof Error ? original.message : String(original ?? '')); this.name = 'AnalysisError';}
  static fromDatabase(cause: Error): AnalysisError {return new AnalysisError('Database', cause);}
  static fromCore(cause: AnalysisSupportError): AnalysisError {return new AnalysisError('Core', cause);}
  static fromWorkflow(error: AnalysisWorkflowError): AnalysisError {return error.kind === 'invalidInput' ? new AnalysisError('InvalidInput', error.message) : new AnalysisError('TemporaryUnavailable');}
}
export function originalError(error: unknown): AiError {
  if (!(error instanceof AnalysisError)) throw error;
  switch (error.kind) {
    case 'Database': return AiError.fromDatabase(error.original);
    case 'InvalidInput': if (typeof error.original !== 'string') throw error; return new AiError('InvalidInput', error.original);
    case 'TemporaryUnavailable': return new AiError('TemporaryUnavailable');
    case 'Core': if (!(error.original instanceof AnalysisSupportError)) throw error; return error.original.intoAiError();
  }
}
