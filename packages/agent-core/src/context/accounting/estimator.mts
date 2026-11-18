// Unique original ContextTokenEstimator owner; accounting.rs at Workbench c54f796.
import {ModelError} from '../../model/types.mts';
import type {ModelMessage,ModelUsage,ToolDefinition} from '../../model/types.mts';
import type {ContextCheckpoint} from '../checkpoint.mts';
import type {CompactionOutput} from '../compaction-strategy.mts';
import type {AutoCompactionScope} from '../accounting.wire.mts';
export const U64_MAX=(1n<<64n)-1n;
export abstract class ContextTokenEstimator {
  async prepareAutoCompaction(_active: bigint | null, _checkpoint: ContextCheckpoint | null): Promise<void> {}
  async persistAutoCompaction(_checkpoint: ContextCheckpoint | null): Promise<void> {}
  autoCompactionScope(): AutoCompactionScope {return 'total';}
  autoCompactionTokens(activeTokens: bigint | null, _checkpoint: ContextCheckpoint | null): bigint | null {return activeTokens;}
  abstract estimate(messages: readonly ModelMessage[], tools: readonly ToolDefinition[]): bigint | null;
  estimateWindow(messages: readonly ModelMessage[], tools: readonly ToolDefinition[], checkpoint: ContextCheckpoint | null): bigint | null {
    const extra = checkpoint === null ? 0n : this.estimateCompaction(checkpoint.output), base = this.estimate(messages, tools);
    if (base === null || extra === null) return null;
    if (base + extra > U64_MAX) throw new ModelError('BudgetExceeded');
    return base + extra;
  }
  observe(_messages: readonly ModelMessage[], _tools: readonly ToolDefinition[], _usage: ModelUsage, _checkpoint: ContextCheckpoint | null): void {}
  estimateCompaction(output: CompactionOutput): bigint | null {return ['text_summary', 'reset_window'].includes(output.kind) ? 0n : null;}
  textByteBudget(_tokens: bigint): bigint | null {return null;}
}
