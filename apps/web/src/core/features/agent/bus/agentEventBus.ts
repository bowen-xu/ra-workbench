import type { AgentContextDirectory } from "../context/contextDirectoryGateway";

export const OPEN_AGENT_CONVERSATION = "research-assistant:open-agent-conversation";
export const AGENT_DIRECTORY_CHANGED_EVENT = "research-assistant:agent-directory-changed";
export const CONVERSATION_TITLE_CHANGED_EVENT = "research-assistant:conversation-title-changed";
export const CONVERSATION_CONTEXT_CHANGED_EVENT = "research-assistant:conversation-context-changed";
export const CONVERSATION_DELETION_RECOVERY_CHANGED_EVENT =
  "research-assistant:conversation-deletion-recovery-changed";
export const CONVERSATION_FORK_RECOVERY_CHANGED_EVENT =
  "research-assistant:conversation-fork-recovery-changed";

export interface OpenAgentConversation {
  readonly id: string;
  readonly resolve: () => void;
  readonly reject: (reason: unknown) => void;
}

export interface AgentDirectoryChangedPayload {
  readonly id: string;
  readonly directory: AgentContextDirectory | null;
}

export interface ConversationTitleChangedPayload {
  readonly conversationId?: string;
}

export interface ConversationContextChangedPayload {
  readonly id: string;
}

const INTERNAL_BUS_FLAG = Symbol("agentEventBusDispatched");
type TaggedDomEvent = Event & { [INTERNAL_BUS_FLAG]?: boolean };

function createDomBridgedChannel<Payload>(options: {
  readonly eventName: string;
  readonly toDomEvent: (payload: Payload) => Event;
  readonly fromDomEvent: (event: Event) => Payload | null;
}) {
  const listeners = new Set<(payload: Payload, domEvent?: Event) => void>();

  return {
    publish(payload: Payload): boolean {
      let handled = false;
      for (const listener of [...listeners]) {
        listener(payload);
        handled = true;
      }
      if (typeof window !== "undefined") {
        const domEvent = options.toDomEvent(payload) as TaggedDomEvent;
        domEvent[INTERNAL_BUS_FLAG] = true;
        const notPrevented = window.dispatchEvent(domEvent);
        if (!notPrevented) {
          handled = true;
        }
      }
      return handled;
    },

    subscribe(listener: (payload: Payload, domEvent?: Event) => void): () => void {
      listeners.add(listener);
      const domHandler = (event: Event): void => {
        if ((event as TaggedDomEvent)[INTERNAL_BUS_FLAG]) {
          return;
        }
        const decoded = options.fromDomEvent(event);
        if (decoded !== null) {
          listener(decoded, event);
        }
      };
      if (typeof window !== "undefined") {
        window.addEventListener(options.eventName, domHandler);
      }
      return () => {
        listeners.delete(listener);
        if (typeof window !== "undefined") {
          window.removeEventListener(options.eventName, domHandler);
        }
      };
    },
  };
}

const openConversationChannel = createDomBridgedChannel<OpenAgentConversation>({
  eventName: OPEN_AGENT_CONVERSATION,
  toDomEvent: detail => new CustomEvent<OpenAgentConversation>(OPEN_AGENT_CONVERSATION, { detail, cancelable: true }),
  fromDomEvent: event => (event instanceof CustomEvent && event.detail ? (event.detail as OpenAgentConversation) : null),
});

const directoryChangedChannel = createDomBridgedChannel<AgentDirectoryChangedPayload>({
  eventName: AGENT_DIRECTORY_CHANGED_EVENT,
  toDomEvent: detail => new CustomEvent<AgentDirectoryChangedPayload>(AGENT_DIRECTORY_CHANGED_EVENT, { detail }),
  fromDomEvent: event =>
    event instanceof CustomEvent && event.detail ? (event.detail as AgentDirectoryChangedPayload) : null,
});

const titleChangedChannel = createDomBridgedChannel<ConversationTitleChangedPayload>({
  eventName: CONVERSATION_TITLE_CHANGED_EVENT,
  toDomEvent: detail =>
    detail.conversationId !== undefined
      ? new CustomEvent<ConversationTitleChangedPayload>(CONVERSATION_TITLE_CHANGED_EVENT, { detail })
      : new Event(CONVERSATION_TITLE_CHANGED_EVENT),
  fromDomEvent: event =>
    event instanceof CustomEvent && event.detail ? (event.detail as ConversationTitleChangedPayload) : {},
});

const contextChangedChannel = createDomBridgedChannel<ConversationContextChangedPayload>({
  eventName: CONVERSATION_CONTEXT_CHANGED_EVENT,
  toDomEvent: detail =>
    new CustomEvent<ConversationContextChangedPayload>(CONVERSATION_CONTEXT_CHANGED_EVENT, { detail }),
  fromDomEvent: event =>
    event instanceof CustomEvent && event.detail && typeof (event.detail as { id?: unknown }).id === "string"
      ? (event.detail as ConversationContextChangedPayload)
      : null,
});

const deletionRecoveryChannel = createDomBridgedChannel<Storage>({
  eventName: CONVERSATION_DELETION_RECOVERY_CHANGED_EVENT,
  toDomEvent: storage => new CustomEvent<Storage>(CONVERSATION_DELETION_RECOVERY_CHANGED_EVENT, { detail: storage }),
  fromDomEvent: event => (event instanceof CustomEvent && event.detail ? (event.detail as Storage) : null),
});

const forkRecoveryChannel = createDomBridgedChannel<Storage>({
  eventName: CONVERSATION_FORK_RECOVERY_CHANGED_EVENT,
  toDomEvent: storage => new CustomEvent<Storage>(CONVERSATION_FORK_RECOVERY_CHANGED_EVENT, { detail: storage }),
  fromDomEvent: event => (event instanceof CustomEvent && event.detail ? (event.detail as Storage) : null),
});

export const agentEventBus = {
  requestOpenConversation(id: string): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const handled = openConversationChannel.publish({ id, resolve, reject });
      if (!handled) {
        reject(new Error("当前界面未接入对话导航。"));
      }
    });
  },
  onOpenConversation(handler: (request: OpenAgentConversation) => void): () => void {
    return openConversationChannel.subscribe((request, domEvent) => {
      domEvent?.preventDefault();
      handler(request);
    });
  },

  emitDirectoryChanged(payload: AgentDirectoryChangedPayload): void {
    directoryChangedChannel.publish(payload);
  },
  onDirectoryChanged(handler: (payload: AgentDirectoryChangedPayload) => void): () => void {
    return directoryChangedChannel.subscribe(payload => handler(payload));
  },

  emitConversationTitleChanged(conversationId?: string): void {
    titleChangedChannel.publish(conversationId === undefined ? {} : { conversationId });
  },
  onConversationTitleChanged(handler: (payload: ConversationTitleChangedPayload) => void): () => void {
    return titleChangedChannel.subscribe(payload => handler(payload));
  },

  emitConversationContextChanged(id: string): void {
    contextChangedChannel.publish({ id });
  },
  onConversationContextChanged(id: string, handler: () => void): () => void {
    return contextChangedChannel.subscribe(payload => {
      if (payload.id === id) {
        handler();
      }
    });
  },

  emitDeletionRecoveryChanged(storage: Storage): void {
    deletionRecoveryChannel.publish(storage);
  },
  onDeletionRecoveryChanged(storage: Storage, handler: () => void): () => void {
    return deletionRecoveryChannel.subscribe(target => {
      if (target === storage) {
        handler();
      }
    });
  },

  emitForkRecoveryChanged(storage: Storage): void {
    forkRecoveryChannel.publish(storage);
  },
  onForkRecoveryChanged(storage: Storage, handler: () => void): () => void {
    return forkRecoveryChannel.subscribe(target => {
      if (target === storage) {
        handler();
      }
    });
  },
} as const;
