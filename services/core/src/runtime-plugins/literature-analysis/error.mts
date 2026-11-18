// Original literature_analysis/error.rs. Original SQL/Core causes remain with their actual owner.
import type {AnalysisWorkflowError} from '@research-assistant/workbench-backend-sdk/analysis-workflow';
import type {AnalysisSupportError} from '../../ai/analysis-support.mts';
export class AnalysisError extends Error {
  constructor(readonly kind: 'Database' | 'InvalidInput' | 'TemporaryUnavailable' | 'Core', readonly original?: Error | string | AnalysisSupportError) {super(kind === 'TemporaryUnavailable' ? 'analysis temporarily unavailable' : original instanceof Error ? original.message : String(original ?? '')); this.name = 'AnalysisError';}
  static fromDatabase(cause: Error): AnalysisError {return new AnalysisError('Database', cause);}
  static fromCore(cause: AnalysisSupportError): AnalysisError {return new AnalysisError('Core', cause);}
  static fromWorkflow(error: AnalysisWorkflowError): AnalysisError {return error.kind === 'invalidInput' ? new AnalysisError('InvalidInput', error.message) : new AnalysisError('TemporaryUnavailable');}
}
