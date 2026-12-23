import { useEffect, useState } from "react";
import { ShieldAlert } from "lucide-react";

import {
  agentPluginToolApprovalGateway,
  listenPlatformEvent,
  type PluginToolApprovalDecision,
  type PluginToolApprovalGateway,
  type PluginToolApprovalRequest,
} from "../../../public/agent";
import { notify } from "../../../public/feedback";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "../../../public/ui";

function formatArgumentsPreview(rawJson: string): string {
  try {
    return JSON.stringify(JSON.parse(rawJson), null, 2);
  } catch {
    return rawJson;
  }
}

function matchesApprovalChangedPayload(payload: unknown, conversationId: string): boolean {
  if (typeof payload !== "object" || payload === null) {
    return true;
  }
  const record = payload as { readonly conversationId?: unknown; readonly rootConversationId?: unknown };
  const targetConv = typeof record.conversationId === "string" ? record.conversationId : null;
  const rootConv = typeof record.rootConversationId === "string" ? record.rootConversationId : null;
  if (targetConv === null && rootConv === null) {
    return true;
  }
  return targetConv === conversationId || rootConv === conversationId;
}

export function PluginToolApprovalPanel({
  conversationId,
  gateway = agentPluginToolApprovalGateway,
}: {
  readonly conversationId: string;
  readonly gateway?: PluginToolApprovalGateway;
}): React.JSX.Element | null {
  const [requests, setRequests] = useState<readonly PluginToolApprovalRequest[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    let inFlight = false;
    setRequests([]);

    const refresh = async (): Promise<void> => {
      if (inFlight) return;
      inFlight = true;
      try {
        const next = await gateway.pending(conversationId);
        if (active) setRequests(next);
      } catch {
        /* Preview or non-desktop hosts without approval IPC remain fail-closed (no auto-grant). */
      } finally {
        inFlight = false;
      }
    };

    void refresh();
    let disposeEvent: (() => void) | undefined;
    try {
      void Promise.resolve(
        listenPlatformEvent("research-assistant:agent-plugin-tool-approval-changed", payload => {
          if (matchesApprovalChangedPayload(payload, conversationId)) {
            void refresh();
          }
        }),
      )
        .then(unlisten => {
          if (!active) unlisten();
          else disposeEvent = unlisten;
        })
        .catch(() => undefined);
    } catch {
      /* Event bridge unavailable in isolated unit tests. */
    }
    const handleWindowFocus = (): void => {
      void refresh();
    };
    window.addEventListener("focus", handleWindowFocus);

    return () => {
      active = false;
      window.removeEventListener("focus", handleWindowFocus);
      disposeEvent?.();
    };
  }, [conversationId, gateway]);

  async function decide(
    request: PluginToolApprovalRequest,
    decision: PluginToolApprovalDecision,
  ): Promise<void> {
    setBusyId(request.id);
    try {
      await gateway.decide(conversationId, request.id, decision);
      setRequests(current => current.filter(item => item.id !== request.id));
    } catch (reason: unknown) {
      notify.error(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusyId(null);
    }
  }

  if (requests.length === 0) {
    return null;
  }

  return (
    <section
      aria-label="插件工具调用审批"
      className="mx-4 my-1.5 flex max-h-[32vh] flex-col gap-2 overflow-y-auto"
    >
      {requests.map(request => {
        const busy = busyId !== null;
        return (
          <Card key={request.id} size="sm" className="border-border bg-card shadow-xs">
            <CardHeader className="pb-1">
              <div className="flex items-center justify-between gap-2">
                <CardTitle className="flex items-center gap-1.5 text-[length:var(--ui-font-body)]">
                  <ShieldAlert aria-hidden="true" className="size-4 text-destructive" />
                  <span>需要确认插件写入操作</span>
                </CardTitle>
                <Badge variant="outline">
                  {request.pluginId} · {request.displayToolName}
                </Badge>
              </div>
              <CardDescription className="text-[length:var(--ui-font-meta)]">
                {request.description}
              </CardDescription>
            </CardHeader>
            <CardContent className="pt-1 pb-2">
              <pre
                aria-label="待执行工具参数"
                className="max-h-28 overflow-auto rounded-xl bg-muted/60 px-3 py-2 font-mono text-[length:var(--ui-font-caption)] text-foreground"
              >
                {formatArgumentsPreview(request.argumentsJson)}
              </pre>
            </CardContent>
            <CardFooter className="flex flex-wrap items-center justify-end gap-1.5 pt-1">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() => void decide(request, "deny")}
              >
                拒绝
              </Button>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={busy}
                onClick={() => void decide(request, "allow_session")}
              >
                本会话允许
              </Button>
              <Button
                type="button"
                variant="default"
                size="sm"
                disabled={busy}
                onClick={() => void decide(request, "allow_once")}
              >
                允许本次
              </Button>
            </CardFooter>
          </Card>
        );
      })}
    </section>
  );
}
