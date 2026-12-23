import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, ShieldAlert, ShieldCheck } from "lucide-react";
import type { SystemDocumentGateway } from "@research-assistant/core/agent";

import {
  agentPluginToolApprovalGateway,
  listenPlatformEvent,
  type PluginToolApprovalDecision,
  type PluginToolApprovalGateway,
  type PluginToolApprovalRequest,
} from "../../../public/agent";
import { notify } from "../../../public/feedback";
import {
  systemDocumentGateway as defaultSystemDocumentGateway,
  type BubbledSystemDocumentApproval,
} from "../../../public/settings";
import { TextDiffEditor } from "../../../public/textEditor";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  Checkbox,
  Label,
} from "../../../public/ui";

export interface AgentApprovalQueueProps {
  readonly conversationId: string;
  readonly active?: boolean;
  readonly includePluginTools?: boolean;
  readonly pluginToolGateway?: PluginToolApprovalGateway;
  readonly systemDocumentGateway?: SystemDocumentGateway;
  readonly initialPluginToolApprovals?: readonly PluginToolApprovalRequest[] | undefined;
  readonly initialSystemDocumentApprovals?: readonly BubbledSystemDocumentApproval[] | undefined;
  readonly skipInitialFetch?: boolean;
}

type QueueItem =
  | {
      readonly key: string;
      readonly kind: "plugin";
      readonly createdAtMs: number;
      readonly arrivalSeq: number;
      readonly request: PluginToolApprovalRequest;
    }
  | {
      readonly key: string;
      readonly kind: "doc";
      readonly createdAtMs: number;
      readonly arrivalSeq: number;
      readonly request: BubbledSystemDocumentApproval;
    };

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

export function AgentApprovalQueue({
  conversationId,
  includePluginTools = true,
  pluginToolGateway = agentPluginToolApprovalGateway,
  systemDocumentGateway = defaultSystemDocumentGateway,
  initialPluginToolApprovals,
  initialSystemDocumentApprovals,
  skipInitialFetch = false,
}: AgentApprovalQueueProps): React.JSX.Element | null {
  const [pluginRequests, setPluginRequests] = useState<readonly PluginToolApprovalRequest[]>(() => initialPluginToolApprovals ?? []);
  const [docRequests, setDocRequests] = useState<readonly BubbledSystemDocumentApproval[]>(() => initialSystemDocumentApprovals ?? []);
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [applyToAllSubagents, setApplyToAllSubagents] = useState(true);
  const scopeCheckboxId = useId();

  const arrivalSeqRef = useRef<Map<string, number>>(new Map());
  const nextSeqRef = useRef(1);
  const inFlightRef = useRef(false);
  const mountedRef = useRef(true);
  const previousItemsRef = useRef<readonly QueueItem[]>([]);

  const refresh = useCallback(async (): Promise<void> => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    try {
      const [nextPlugins, nextDocs] = await Promise.all([
        includePluginTools
          ? pluginToolGateway.pending(conversationId).catch(() => null)
          : Promise.resolve([] as readonly PluginToolApprovalRequest[]),
        systemDocumentGateway.pending(conversationId).catch(() => null),
      ]);
      if (!mountedRef.current) return;
      if (nextPlugins !== null) setPluginRequests(nextPlugins);
      if (nextDocs !== null) setDocRequests(nextDocs as readonly BubbledSystemDocumentApproval[]);
    } finally {
      inFlightRef.current = false;
    }
  }, [conversationId, includePluginTools, pluginToolGateway, systemDocumentGateway]);

  useEffect(() => {
    if (initialPluginToolApprovals !== undefined) {
      setPluginRequests(initialPluginToolApprovals);
    }
  }, [initialPluginToolApprovals]);

  useEffect(() => {
    if (initialSystemDocumentApprovals !== undefined) {
      setDocRequests(initialSystemDocumentApprovals);
    }
  }, [initialSystemDocumentApprovals]);

  useEffect(() => {
    mountedRef.current = true;
    arrivalSeqRef.current.clear();
    nextSeqRef.current = 1;
    if (initialPluginToolApprovals === undefined) setPluginRequests([]);
    if (initialSystemDocumentApprovals === undefined) setDocRequests([]);
    setActiveKey(null);
    setBusyKey(null);
    setApplyToAllSubagents(true);

    if (!skipInitialFetch) {
      void refresh();
    }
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
          if (!mountedRef.current) unlisten();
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
      mountedRef.current = false;
      window.removeEventListener("focus", handleWindowFocus);
      disposeEvent?.();
    };
  }, [conversationId, refresh, skipInitialFetch]);

  const items = useMemo<readonly QueueItem[]>(() => {
    const map = arrivalSeqRef.current;
    const merged: QueueItem[] = [];
    const seen = new Set<string>();
    for (const req of pluginRequests) {
      const key = `plugin:${req.id}`;
      seen.add(key);
      if (!map.has(key)) map.set(key, nextSeqRef.current++);
      merged.push({
        key,
        kind: "plugin",
        createdAtMs: typeof req.createdAtMs === "number" && Number.isFinite(req.createdAtMs) ? req.createdAtMs : 0,
        arrivalSeq: map.get(key)!,
        request: req,
      });
    }
    for (const req of docRequests) {
      const key = `doc:${req.id}`;
      seen.add(key);
      if (!map.has(key)) map.set(key, nextSeqRef.current++);
      merged.push({
        key,
        kind: "doc",
        createdAtMs: typeof req.createdAtMs === "number" && Number.isFinite(req.createdAtMs) ? req.createdAtMs : 0,
        arrivalSeq: map.get(key)!,
        request: req,
      });
    }
    for (const existingKey of [...map.keys()]) {
      if (!seen.has(existingKey)) map.delete(existingKey);
    }
    merged.sort((a, b) => (a.createdAtMs - b.createdAtMs) || (a.arrivalSeq - b.arrivalSeq));
    return merged;
  }, [pluginRequests, docRequests]);

  // Lock focus on the active item while it remains in the queue; advance cleanly when removed.
  useEffect(() => {
    const previous = previousItemsRef.current;
    previousItemsRef.current = items;
    if (items.length === 0) {
      if (activeKey !== null) setActiveKey(null);
      return;
    }
    if (activeKey !== null && items.some(item => item.key === activeKey)) {
      return;
    }
    if (activeKey !== null) {
      const oldIndex = previous.findIndex(item => item.key === activeKey);
      const nextIndex = oldIndex >= 0 ? Math.min(oldIndex, items.length - 1) : 0;
      setActiveKey(items[nextIndex]!.key);
      return;
    }
    setActiveKey(items[0]!.key);
  }, [items, activeKey]);

  // Reset the subagent batch-allow checkbox to checked whenever switching to another card.
  useEffect(() => {
    setApplyToAllSubagents(true);
  }, [activeKey]);

  if (items.length === 0) {
    return null;
  }

  const activeIndex = Math.max(0, items.findIndex(item => item.key === activeKey));
  const current = items[activeIndex] ?? items[0]!;
  const busy = busyKey !== null;

  async function decidePlugin(
    request: PluginToolApprovalRequest,
    decision: PluginToolApprovalDecision,
  ): Promise<void> {
    const key = `plugin:${request.id}`;
    setBusyKey(key);
    try {
      await pluginToolGateway.decide(conversationId, request.id, decision);
      setPluginRequests(list => list.filter(item => item.id !== request.id));
      inFlightRef.current = false;
      await refresh();
    } catch (reason: unknown) {
      notify.error(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (mountedRef.current) setBusyKey(null);
    }
  }

  async function decideDoc(
    request: BubbledSystemDocumentApproval,
    allow: boolean,
  ): Promise<void> {
    const key = `doc:${request.id}`;
    setBusyKey(key);
    try {
      await systemDocumentGateway.decide(conversationId, request.id, allow);
      setDocRequests(list => list.filter(item => item.id !== request.id));
      inFlightRef.current = false;
      await refresh();
    } catch (reason: unknown) {
      notify.error(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (mountedRef.current) setBusyKey(null);
    }
  }

  const sourceTitle = current.request.sourceSubagentTitle ?? null;
  const isFromSubagent =
    (sourceTitle !== null && sourceTitle.length > 0) ||
    current.request.conversationId !== conversationId ||
    (current.request.rootConversationId !== undefined &&
      current.request.conversationId !== current.request.rootConversationId);

  const otherSameToolCount = current.kind === "plugin"
    ? items.filter(
        item =>
          item.kind === "plugin" &&
          item.key !== current.key &&
          item.request.toolName === current.request.toolName,
      ).length
    : 0;

  return (
    <section
      aria-label="操作审批队列"
      className="mx-4 my-1.5 flex flex-col gap-1.5"
    >
      <Card size="sm" className="border-border bg-card shadow-xs">
        <CardHeader className="pb-1">
          {items.length > 1 && (
            <div className="mb-1 flex items-center justify-between gap-2 border-b border-border/70 pb-1.5">
              <span
                className="text-[length:var(--ui-font-caption)] font-medium text-muted-foreground tabular-nums"
                data-approval-queue-counter
              >
                待处理 {activeIndex + 1} / {items.length}
              </span>
              <div className="flex items-center gap-1">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-6 px-2 text-[length:var(--ui-font-caption)]"
                  disabled={busy || activeIndex <= 0}
                  onClick={() => setActiveKey(items[Math.max(0, activeIndex - 1)]!.key)}
                >
                  <ChevronLeft aria-hidden="true" className="size-3.5" />
                  <span>上一条</span>
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-6 px-2 text-[length:var(--ui-font-caption)]"
                  disabled={busy || activeIndex >= items.length - 1}
                  onClick={() => setActiveKey(items[Math.min(items.length - 1, activeIndex + 1)]!.key)}
                >
                  <span>下一条</span>
                  <ChevronRight aria-hidden="true" className="size-3.5" />
                </Button>
              </div>
            </div>
          )}

          {current.kind === "plugin" ? (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <CardTitle className="flex items-center gap-1.5 text-[length:var(--ui-font-body)]">
                  <ShieldAlert aria-hidden="true" className="size-4 text-destructive" />
                  <span>需要确认插件写入操作</span>
                </CardTitle>
                <div className="flex flex-wrap items-center gap-1.5">
                  {isFromSubagent && (
                    <Badge variant="secondary" data-subagent-source-badge>
                      来自子智能体 · {sourceTitle || "子智能体"}
                    </Badge>
                  )}
                  <Badge variant="outline">
                    {current.request.pluginId} · {current.request.displayToolName}
                  </Badge>
                </div>
              </div>
              <CardDescription className="text-[length:var(--ui-font-meta)]">
                {current.request.description}
              </CardDescription>
            </>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <CardTitle className="flex items-center gap-1.5 text-[length:var(--ui-font-body)]">
                  <ShieldCheck aria-hidden="true" className="size-4 text-primary" />
                  <span>允许修改内置文档？</span>
                </CardTitle>
                <div className="flex flex-wrap items-center gap-1.5">
                  {isFromSubagent && (
                    <Badge variant="secondary" data-subagent-source-badge>
                      来自子智能体 · {sourceTitle || "子智能体"}
                    </Badge>
                  )}
                  <Badge variant="outline">{current.request.name}</Badge>
                </div>
              </div>
              <CardDescription className="text-[length:var(--ui-font-meta)]">
                {current.request.path}
              </CardDescription>
            </>
          )}
        </CardHeader>

        <CardContent className="pt-1 pb-2">
          {current.kind === "plugin" ? (
            <div className="flex flex-col gap-2">
              <pre
                aria-label="待执行工具参数"
                className="max-h-28 overflow-auto rounded-xl bg-muted/60 px-3 py-2 font-mono text-[length:var(--ui-font-caption)] text-foreground"
              >
                {formatArgumentsPreview(current.request.argumentsJson)}
              </pre>
              {isFromSubagent && (
                <div className="flex flex-col gap-1 rounded-xl bg-muted/40 px-3 py-2">
                  <div className="flex items-center gap-2">
                    <Checkbox
                      id={scopeCheckboxId}
                      checked={applyToAllSubagents}
                      disabled={busy}
                      onCheckedChange={(checked) => setApplyToAllSubagents(checked === true)}
                    />
                    <Label
                      htmlFor={scopeCheckboxId}
                      className="cursor-pointer text-[length:var(--ui-font-meta)] font-normal text-foreground"
                    >
                      本会话允许时，同时对主对话和其他子智能体生效
                    </Label>
                  </div>
                  {applyToAllSubagents && otherSameToolCount > 0 && (
                    <p className="m-0 pl-6 text-[length:var(--ui-font-caption)] text-muted-foreground">
                      将一并放行队列中另外 {otherSameToolCount} 个子智能体的同类请求
                    </p>
                  )}
                </div>
              )}
            </div>
          ) : (
            <details className="rounded-xl bg-muted/40 px-3 py-2 text-[length:var(--ui-font-caption)]">
              <summary className="cursor-pointer text-[length:var(--ui-font-meta)] text-foreground">
                查看本次修改
              </summary>
              <div className="mt-2 max-h-40 overflow-auto">
                <TextDiffEditor
                  revealFirstChange
                  content={current.request.after}
                  baseline={current.request.before}
                  label="待授权的修改"
                />
              </div>
            </details>
          )}
        </CardContent>

        <CardFooter className="flex flex-wrap items-center justify-end gap-1.5 pt-1">
          {current.kind === "plugin" ? (
            <>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() => void decidePlugin(current.request, "deny")}
              >
                拒绝
              </Button>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={busy}
                onClick={() =>
                  void decidePlugin(
                    current.request,
                    isFromSubagent && !applyToAllSubagents ? "allow_subagent_session" : "allow_session",
                  )
                }
              >
                本会话允许
              </Button>
              <Button
                type="button"
                variant="default"
                size="sm"
                disabled={busy}
                onClick={() => void decidePlugin(current.request, "allow_once")}
              >
                允许本次
              </Button>
            </>
          ) : (
            <>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() => void decideDoc(current.request, false)}
              >
                拒绝
              </Button>
              <Button
                type="button"
                variant="default"
                size="sm"
                disabled={busy}
                onClick={() => void decideDoc(current.request, true)}
              >
                允许本次写入
              </Button>
            </>
          )}
        </CardFooter>
      </Card>
    </section>
  );
}
