// Original core/ai/analysis_support.rs (retired workflow host; retains error boundary).
import {isPaperContextError} from '../agent/reading-context.mts';
import {AiError, AiCommandError} from './error.mts';
export {AiCommandError};
export class AnalysisSupportError extends Error {
  static paperContext(error: unknown): AnalysisSupportError {
    if (!isPaperContextError(error)) throw error;
    switch (error) {
      case 'invalidInput': case 'conflict': case 'budget': return new AnalysisSupportError(new AiError('InvalidInput', '论文分析共享上下文无效或超过预算'));
      case 'unavailable': case 'corrupt': return new AnalysisSupportError(new AiError('TemporaryUnavailable'));
    }
  }
  constructor(readonly error: AiError) {super(error.message);}
  intoAiError() {return this.error;}
  intoCommandError() {return AiCommandError.from(this.error);}
  static canceled() {return new AnalysisSupportError(new AiError('Canceled'));}
}
