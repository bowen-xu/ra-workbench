import { useNotificationState } from "../../../services/useNotificationState";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { SourceRetrievalService } from "@research-assistant/core/ai";
import { getOptionalCapability } from "../../../public/domainCapabilities";
import { getCapabilityServiceRevision, subscribeCapabilityServices } from "../../../runtime/plugins/capabilityServices";
import { SourceRetrievalControl, type PendingSourceRetrieval } from "../presentation/SourceRetrievalControl";
import type { AgentSubmitOptions } from "../presentation/AgentPanel";
/** Reuses the optional `source.retrieval@1` capability; the Agent only receives a confirmed trace. */

export function useConversationRetrieval(confirmed: (text: string, options: AgentSubmitOptions, traceId: string, submissionRequestId?: string) => void) {
  useSyncExternalStore(subscribeCapabilityServices, getCapabilityServiceRevision);
  const service = getOptionalCapability<SourceRetrievalService>("source.retrieval", 1);
  const serviceRef = useRef(service);
  serviceRef.current = service;
  const [pending, setPending] = useState<(PendingSourceRetrieval & {
    options: AgentSubmitOptions;
    submissionRequestId?: string;
  })>();
  const [error, setError] = useNotificationState("error");
  const epoch = useRef(0);
  const request = useRef<string | undefined>(undefined);
  function cancel(): void {
    epoch.current += 1;
    if (request.current) {
      void serviceRef.current?.cancel(request.current).catch(() => undefined);
    }
    request.current = undefined;
    setPending(undefined);
  }
  useEffect(() => () => {
    epoch.current += 1;
    if (request.current) {
      void serviceRef.current?.cancel(request.current).catch(() => undefined);
    }
  }, []);
  async function search(text: string, options: AgentSubmitOptions, submissionRequestId?: string): Promise<void> {
    if (request.current)
      return;
    const currentService = serviceRef.current ?? getOptionalCapability<SourceRetrievalService>("source.retrieval", 1);
    if (!currentService) {
      setError("当前未安装可用的来源检索能力，消息已保留。");
      return;
    }
    const current = ++epoch.current, clientRequestId = crypto.randomUUID();
    request.current = clientRequestId;
    setError(undefined);
    setPending({
      text,
      options,
      ...(submissionRequestId ? { submissionRequestId } : {}),
      isLoading: true,
    });
    try {
      const preview = await currentService.preview({ clientRequestId, query: text });
      if (epoch.current === current) {
        setPending({
          text,
          options,
          ...(submissionRequestId ? { submissionRequestId } : {}),
          preview,
          isLoading: false,
        });
      }
    } catch {
      if (epoch.current === current) {
        setPending(undefined);
        request.current = undefined;
        setError("参考来源检索失败，消息已保留，请重试。");
      }
    }
  }
  return {
    available: Boolean(service),
    search,
    pending: !!pending,
    controls: pending || error ? <>
  {pending && <SourceRetrievalControl checked disabled pending={pending} onCancel={cancel} onChange={() => undefined} onConfirm={() => {
          if (!pending.preview)
            return;
          const { text, options, preview, submissionRequestId } = pending;
          cancel();
          confirmed(text, options, preview.traceId, submissionRequestId);
        }}/>}

  </> : null,
  };
}
