/** Presentation of a durable queue claim; this never changes its ownership. */
export type QueuePreparingPresentation = "none" | "sending" | "sent" | "recovery";

interface IndependentOwner {
  readonly phase: string;
  readonly record: {
    readonly intent: {
      readonly queue: {
        readonly inputId: string;
      } | null;
    };
    readonly committed: {
      readonly result: {
        readonly turnId: string;
      };
    } | null;
    readonly start?: {
      readonly request: {
        readonly conversationId: string;
        readonly requestId: string;
        readonly queue: {
          readonly inputId: string;
        } | null;
      };
      readonly result: {
        readonly conversationId: string;
        readonly requestId: string;
        readonly turnId: string;
      } | null;
    } | null;
  } | null;
}

export function independentQueuePreparingPresentation(inputId: string | null | undefined, owner: IndependentOwner | undefined, busy: boolean, activeDispatchInputId?: string | null): QueuePreparingPresentation {
  if (!inputId)
    return "none";
  // The queue claim may arrive before the owner snapshot of the same live
  // dispatch. Do not treat a known in-flight input as a recovered operation.
  if (busy && activeDispatchInputId === inputId && (!owner || (owner.phase === "idle" && !owner.record))) {
    return "sending";
  }
  if (owner?.record?.intent.queue?.inputId !== inputId)
    return "recovery";
  const start = owner.record.start, receipt = start?.result;
  if (owner.phase === "started" && receipt && start.request.queue?.inputId === inputId && start.request.conversationId === receipt.conversationId
    && start.request.requestId === receipt.requestId && owner.record.committed?.result.turnId === receipt.turnId) {
    return "sent";
  }
  if (busy && (["saving", "sending", "starting"].includes(owner.phase)
    || (owner.phase === "ready" && activeDispatchInputId === inputId))) {
    return "sending";
  }
  return "recovery";
}
