// Original service/notifications.rs: refresh only reliable lifecycle boundaries.
import type { AgentSessionService } from '../service.mts';
import type { AppStore } from '../../storage/index.mts';
import type { CommittedBatch } from '@research-assistant/agent-core/session';

export function installAppNotifications(this: AgentSessionService, store: AppStore): void {
  this.activityChanged = () => store.notifyAgentActivityChanged();
  this.subtasksChanged = () => store.notifyAgentSubtasksChanged();
}

export function notifyLifecycle(this: AgentSessionService, receipt: CommittedBatch): void {
  if (receipt.events.some(event => ['turnStarted', 'turnFinished', 'conversationRolledBack'].includes(event.payload().type))) {
    this.activityChanged?.();
  }
}

export function notifyDeleted(this: AgentSessionService): void {
  this.activityChanged?.();
  this.subtasksChanged?.();
}
