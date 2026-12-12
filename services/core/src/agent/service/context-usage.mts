// Original service/context_usage.rs: same application Database and executor.
import { StoreError } from '@research-assistant/agent-core/conversation';
import type { ModelIdentity } from '@research-assistant/agent-core/protocol';
import { AgentServiceError, type AgentSessionService } from '../service.mts';
import type { WindowUsageSample, WindowUsageResponse } from '../context-usage.mts';
import * as repository from '../repository/context-usage.mts';

function map(cause: unknown, id: string): AgentServiceError {
  const code = (cause as {
    code?: string;
  }).code;
  return new AgentServiceError('Storage', new StoreError(code === 'Invalid' ? 'InvalidBatch' : code === 'NotFound' ? 'NotFound' : code === 'Conflict' ? 'WriterConflict' : code === 'Corrupt' ? 'CorruptHistory' : 'Unavailable', { conversation_id: id }));
}

export async function recordContextUsage(this: AgentSessionService, conversation: string, sample: WindowUsageSample): Promise<void> {
  if (this.compactionDb === null)
    return;
  const guard = await this.compactionDb.lock();
  try {
    await repository.record(guard.raw, conversation, sample);
  } catch (cause) {
    throw map(cause, conversation);
  } finally {
    await guard.close();
  }
}

export async function contextUsage(this: AgentSessionService, conversation: string, model: ModelIdentity): Promise<WindowUsageResponse> {
  if (this.compactionDb === null)
    throw new AgentServiceError('Unavailable');
  const guard = await this.compactionDb.lock();
  try {
    return await repository.read(guard.raw, conversation, model);
  } catch (cause) {
    throw map(cause, conversation);
  } finally {
    await guard.close();
  }
}
