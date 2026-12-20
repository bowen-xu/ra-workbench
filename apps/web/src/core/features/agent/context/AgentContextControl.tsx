import { useNotificationState } from "../../../services/useNotificationState";
import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Settings2, X } from "lucide-react";
import { Badge, Skeleton, Switch } from "../../../public/ui";
import { agentContextKey, isAgentContextGroup, selectAgentContext, type AgentContextSelection, type AgentContextState } from "@research-assistant/core/agent";
import { AgentContextRecommendations } from "./AgentContextRecommendations";
import type { useContextRecommendations } from "./useContextRecommendations";
import type { AgentContextGateway, InheritedContextMetadata } from "../../../services/agentContextGateway";
import { contextCatalogErrorMessage } from "../../../services/agentContextCatalogError";
import { ContextCatalogPages } from "./ContextCatalogPages";
import { selectedCatalogItem, withoutCatalogMembers } from "./contextCatalogSelection";
import type { AgentContextDirectory } from "./contextDirectoryGateway";
import { contextDirectoryGateway } from "./contextDirectoryGateway";
import { getAppStorage } from "../../../runtime/appStorage";
import { ControlHint } from "../../../components/ControlHint";
import "./AgentContextControl.css";
/** Persistent context lives in the header; turn references belong to composer @ bindings. */

export function AgentContextControl({ recommendations, onChange, gateway, disabled, conversationId, onDirectoryChanged, captureDirectoryNavigation, beforeDirectoryChange, pending = false, inheritedContext = null, goalModeAllowed = true, goalPolicySaving = false, onGoalModeAllowedChange }: {
  readonly state: AgentContextState;
  readonly recommendations: ReturnType<typeof useContextRecommendations>;
  readonly onChange: (state: AgentContextState) => void | Promise<void>;
  readonly gateway: AgentContextGateway;
  readonly disabled: boolean;
  readonly pending?: boolean;
  readonly inheritedContext?: InheritedContextMetadata | null;
  readonly beforeDirectoryChange?: () => Promise<void>;
  readonly conversationId: string;
  readonly onDirectoryChanged?: (directory: AgentContextDirectory | null) => void;
  readonly captureDirectoryNavigation?: () => () => boolean;
  readonly goalModeAllowed?: boolean;
  readonly goalPolicySaving?: boolean;
  readonly onGoalModeAllowedChange?: (allowed: boolean) => void | Promise<void>;
}): React.JSX.Element {
  const goalPolicySwitchId = useId();
  const [open, setOpen] = useState(false), [query, setQuery] = useState("");
  const [results, setResults] = useState<readonly AgentContextSelection[]>([]);
  const [loading, setLoading] = useState(false);
  const [editing, setEditing] = useState(false);
  const [, setError] = useNotificationState("error");
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(false);
  const mutation = useRef(false);
  const closeRequested = useRef(false);
  const [directory, setDirectory] = useState<AgentContextDirectory | null>(null);
  const [directoryItem, setDirectoryItem] = useState<AgentContextSelection>();
  const [optimistic, setOptimistic] = useState<AgentContextState | null>(null);
  const autoKey = `research-assistant:context-auto:${conversationId}`;
  const recommendation = recommendations.items[0];
  const base = optimistic ?? recommendations.effective;
  const isDirectoryGroup = (resource: AgentContextSelection["resource"]): boolean => isAgentContextGroup(resource) && !resource.kind.endsWith("Group");
  const legacyProject = directory && !base.persistent.some(item => isDirectoryGroup(item.resource) && item.resource.resourceId === directory.resourceId)
    ? results.find(item => isDirectoryGroup(item.resource) && item.resource.resourceId === directory.resourceId) ?? (directoryItem?.resource.resourceId === directory.resourceId ? directoryItem : undefined) : undefined;
  const displayed = legacyProject && isAgentContextGroup(legacyProject.resource) ? selectAgentContext(withoutCatalogMembers(base, legacyProject), {
    ...legacyProject,
    resource: {
      ...legacyProject.resource,
      newMemberAccess: "readWrite",
      parts: legacyProject.resource.parts.map(part => ({ ...part, access: "readWrite" })),
    },
  }, "persistent") : base;
  const isInherited = inheritedContext !== null;
  const locked = disabled || editing || isInherited;
  const directories = gateway.directories ?? contextDirectoryGateway;
  function finishClose(): void {
    // Let the native modal restore its old focus before React returns focus to
    // the current trigger; removing an open dialog can restore it too late.
    dialog.current?.close();
    setOpen(false);
  }
  function close(): void {
    if (mutation.current) {
      closeRequested.current = true;
    } else {
      finishClose();
    }
  }
  useEffect(() => {
    if (open && !dialog.current?.open)
      dialog.current?.showModal();
    if (open) {
      wasOpen.current = true;
    } else if (wasOpen.current && !locked) {
      const frame = requestAnimationFrame(() => {
        trigger.current?.focus();
        wasOpen.current = false;
      });
      return () => cancelAnimationFrame(frame);
    }
  }, [open, locked]);
  useEffect(() => {
    if (!open)
      return;
    let active = true;
    void (pending ? Promise.resolve(null) : directories.read(conversationId)).then(async (value) => {
      if (!active)
        return;
      setDirectory(value);
      if (value && gateway.catalog) {
        const rows = await gateway.catalog(value.title);
        if (active) {
          setDirectoryItem(rows.find(item => isDirectoryGroup(item.resource) && item.resource.resourceId === value.resourceId));
        }
      }
    }).catch(() => {
      if (active)
        setError("无法核对写作项目权限，请重试。");
    });
    return () => {
      active = false;
    };
  }, [open, pending, conversationId, gateway]);
  useEffect(() => {
    if (!open)
      return;
    const escape = (event: KeyboardEvent): void => {
      if (event.key !== "Escape" || event.isComposing)
        return;
      event.preventDefault();
      event.stopPropagation();
      close();
    };
    document.addEventListener("keydown", escape, true);
    return () => document.removeEventListener("keydown", escape, true);
  }, [open]);
  useEffect(() => {
    if (!open)
      return;
    let active = true;
    setLoading(true);
    setError(undefined);
    const timer = setTimeout(() => {
      void (gateway.catalog ?? gateway.search)(query).then(rows => {
        if (active)
          setResults(rows);
      })
        .catch(reason => {
        if (active)
          setError(contextCatalogErrorMessage(reason));
      })
        .finally(() => {
        if (active)
          setLoading(false);
      });
    }, 150);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [open, query, gateway]);
  async function change(item: AgentContextSelection, remove = false): Promise<void> {
    if (locked || mutation.current)
      return;
    mutation.current = true;
    setEditing(true);
    let completed = false;
    try {
      const next = withoutCatalogMembers(displayed, item);
      const changed = remove ? next : selectAgentContext(next, item, "persistent");
      const editable = changed.persistent.filter(row => isAgentContextGroup(row.resource) && !row.resource.kind.endsWith("Group") && row.resource.groupAccess !== "readOnly" && (row.resource.newMemberAccess === "readWrite" || row.resource.parts.some(part => part.selected && part.access === "readWrite")));
      if (editable.length > 1)
        throw new Error("一个对话同时只能编辑一个写作项目；其它项目可设为只读。");
      setOptimistic(changed);
      const target = editable[0]?.resource.resourceId ?? null;
      const previous = directory?.resourceId ?? null;
      // The save may outlive this conversation's selection. Capture ownership
      // before awaiting; a stale completion saves data but must not navigate.
      const canNavigate = target !== previous ? captureDirectoryNavigation?.() : undefined;
      let updated = directory;
      if (target !== previous) {
        await beforeDirectoryChange?.();
        updated = await directories.set(conversationId, previous, target);
      }
      try {
        await onChange(changed);
      } catch (reason) {
        if (target !== previous)
          await directories.set(conversationId, target, previous);
        throw reason;
      }
      setDirectory(updated);
      if (target !== previous) {
        finishClose();
        if (!canNavigate || canNavigate())
          onDirectoryChanged?.(updated);
      }
      recommendations.clear(item);
      if (isAgentContextGroup(item.resource)) {
        for (const part of item.resource.parts) {
          recommendations.clear({ resource: part.resource, label: part.label });
        }
      }
      getAppStorage().setItem(autoKey, "manual");
      setError(undefined);
      completed = true;
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      mutation.current = false;
      setEditing(false);
      setOptimistic(null);
      if (closeRequested.current && completed)
        finishClose();
      closeRequested.current = false;
    }
  }
  const availableKeys = new Set(results.map(item => agentContextKey(item.resource)));
  const rows = [
    ...displayed.persistent.filter(item => !availableKeys.has(agentContextKey(item.resource)) && !results.some(row => selectedCatalogItem(row, { ...displayed, persistent: [item] }))),
    ...results,
  ];
  return <>
  <div className="agent-context-header-controls">
    {!isInherited && recommendation && <AgentContextRecommendations primary={recommendation} selected={recommendations.selected} suggestions={recommendations.items} disabled={locked} onChange={recommendations.choose} {...(recommendations.error ? { error: recommendations.error } : {})}/>}
    <ControlHint content="上下文管理"><button ref={trigger} type="button" className="agent-context-settings" aria-label="上下文管理" aria-haspopup="dialog" disabled={editing} onClick={() => setOpen(true)}><Settings2 aria-hidden="true" size={17}/></button></ControlHint>
  </div>
  {open && createPortal(<dialog ref={dialog} className="agent-context-dialog" aria-label="上下文管理" onCancel={event => {
      event.preventDefault();
      close();
    }}>
    <header><strong>上下文管理</strong><button type="button" aria-label="关闭上下文管理" onClick={close}><X aria-hidden="true" size={17}/></button></header>
    <section className="agent-context-control">
    {isInherited && inheritedContext && (
      <div className="agent-context-inherited-banner" role="note" aria-label="继承上下文只读说明">
        <div className="agent-context-inherited-head">
          <strong>继承自主对话上下文</strong>
          {inheritedContext.maxAccess === "readOnly" && (
            <Badge variant="secondary">当前子智能体已收紧为只读</Badge>
          )}
        </div>
        {inheritedContext.focusLabel && (
          <small>聚焦范围：{inheritedContext.focusLabel}</small>
        )}
        <small>上下文随主对话实时同步，子智能体侧仅可查看，不可修改或放大权限。</small>
      </div>
    )}
    {!isInherited && onGoalModeAllowedChange && <div className="agent-context-policy-row">
      <div className="agent-context-policy-copy">
        <label htmlFor={goalPolicySwitchId}>允许目标模式</label>
        <small>开启后可使用 /goal 与多轮自动推进；关闭后隐藏本对话的目标模式入口。</small>
      </div>
      <Switch
        id={goalPolicySwitchId}
        size="sm"
        aria-label="允许目标模式"
        checked={goalModeAllowed}
        disabled={locked || goalPolicySaving}
        onCheckedChange={(checked) => {
          void onGoalModeAllowedChange(checked);
        }}
      />
    </div>}
    <div className="agent-context-picker">
      <input aria-label="搜索上下文" placeholder="搜索文献、笔记、写作项目" value={query} onChange={event => setQuery(event.target.value)}/>
      {loading ? (
        <div className="context-catalog-pager">
          <div />
          <div className="context-catalog-viewport" role="status" aria-busy="true">
            <span className="sr-only">读取材料……</span>
            <div className="space-y-1.5 py-1" aria-hidden="true">
              {[
                { title: "w-44", badge: "w-14" },
                { title: "w-56", badge: "w-12" },
                { title: "w-36", badge: "w-16" },
                { title: "w-48", badge: "w-12" },
                { title: "w-40", badge: "w-14" },
              ].map((row, index) => (
                <div key={index} className="flex items-center gap-2.5 rounded-xl px-2.5 py-2">
                  <Skeleton aria-hidden="true" className="size-4 shrink-0 rounded-[4px]" />
                  <Skeleton aria-hidden="true" className={`h-3.5 max-w-full flex-1 rounded-md ${row.title}`} />
                  <Skeleton aria-hidden="true" className={`h-5 shrink-0 rounded-full ${row.badge}`} />
                </div>
              ))}
            </div>
          </div>
          <div />
        </div>
      ) : <ContextCatalogPages key={query} rows={rows} state={displayed} disabled={locked} onChange={(item, remove) => void change(item, remove)}/>}
    </div>

    </section>
  </dialog>, document.body)}
  </>;
}
