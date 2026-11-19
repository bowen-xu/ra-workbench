import type {ReadFence} from '@research-assistant/data-runtime';
import type {ContextNeed} from '../../agent/writing-context.mts';
import type {ReadingNeed} from '../../agent/reading-context.mts';
import {Flow, FailureCause} from '../../ai/structured-resource-validation.mts';
import {SqlImmediateFailure, diagnostic} from './types.mts';
/** Only an exact private marker after confirmed rollback can release source input. */
export class SourcePause<Need = ContextNeed> {
  private need: Need | undefined;
  private cause: FailureCause = FailureCause.Original;
  constructor(private readonly operation: string, private readonly phase: string,
    private readonly marker = 'writing_source_decision_required') {}
  static paper(operation: string, phase: string): SourcePause<ReadingNeed> {return new SourcePause(operation, phase, 'paper_source_decision_required');}
  async capture<Value>(result: Promise<Value>, fence: ReadFence): Promise<Value> {
    try {return await result;} catch (flow) {
      if (!(flow instanceof Flow)) throw flow;
      if (flow.kind === 'fail') {this.cause = flow.failure.cause; throw flow.failure.error;}
      this.need = flow.need;
      throw new SqlImmediateFailure('Unavailable', diagnostic(this.operation, fence, this.phase, this.marker));
    }
  }
  async finish<Value>(result: Promise<Value>): Promise<Value> {
    try {return await result;} catch (error) {
      if (error instanceof SqlImmediateFailure && error.kind === 'Unavailable') {
        const detail = error.diagnostic();
        if (detail?.phase === this.phase && detail.safeCause === this.marker) {
          if (this.need === undefined) throw new Error('source pause requires an exact input');
          throw Flow.need(this.need);
        }
      }
      throw Flow.fail({error, cause: this.cause});
    }
  }
}
