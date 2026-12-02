import type {ToolCall} from '@research-assistant/agent-core/model';
import type {ToolOutput} from '@research-assistant/agent-core/runner';
import type {ResourceTools} from './resource-tools.mts';

/** Optional owner supplied by a domain package for source reads that the
 * neutral resource runner cannot perform itself. The payload and result stay
 * behind this boundary; Core only retains the tool lifecycle and cancellation
 * rules. */
export interface ContextRuntimeExtension {
  read(tools: ResourceTools, call: ToolCall): Promise<ToolOutput | null>;
}
