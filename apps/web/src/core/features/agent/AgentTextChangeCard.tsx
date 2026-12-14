import { TextPatchReview } from "./TextPatchReview";
import { useEffect, useMemo, useState } from "react";
import { getStructuredResourceGateway } from "../../services/structuredResourceGateway";
import { notifyTextPatchesChanged } from "./textPatchGateway";
import { openSourceLink } from "./sourceNavigation";
import { textPatchTargets, type TextPatchTarget } from "./textChangeTargets";
import { StructuredChangeCard } from "./StructuredChangeCard";
import { AgentChangeContribution, AgentTurnChangeSummary } from "./AgentTurnChangeSummary";

export { textPatchTargets, type TextPatchTarget } from "./textChangeTargets";

type TargetSupportStatus = "structured" | "plugin-text" | "pending";

function isPromiseLike<T>(value: unknown): value is PromiseLike<T> {
  return (typeof value === "object" || typeof value === "function")
    && value !== null
    && "then" in value
    && typeof (value as PromiseLike<T>).then === "function";
}

function classifyTargetsSync(targets: readonly TextPatchTarget[]): {
  readonly statuses: ReadonlyMap<string, TargetSupportStatus>;
  readonly pendingChecks: readonly { readonly key: string; readonly promise: PromiseLike<boolean> }[];
} {
  const statuses = new Map<string, TargetSupportStatus>();
  const pendingChecks: { readonly key: string; readonly promise: PromiseLike<boolean> }[] = [];
  for (const target of targets) {
    if (target.status !== "applied" || !target.structuredResource || !target.changeId) continue;
    const key = `${target.changeId}:${target.path}`;
    if (target.structuredResource.reviewMode === "text") {
      statuses.set(key, "plugin-text");
      continue;
    }
    try {
      const gateway = getStructuredResourceGateway();
      if (!gateway.supportsTarget) {
        statuses.set(key, "structured");
        continue;
      }
      const result = gateway.supportsTarget({
        resourceId: target.structuredResource.resourceId,
        path: target.path,
      });
      if (isPromiseLike<boolean>(result)) {
        statuses.set(key, "pending");
        pendingChecks.push({ key, promise: result });
      } else {
        statuses.set(key, result ? "structured" : "plugin-text");
      }
    } catch {
      // Preserve structured card diagnostic path if the structured review gateway itself fails to resolve.
      statuses.set(key, "structured");
    }
  }
  return { statuses, pendingChecks };
}

/** Shared Edited-file card for plugin-managed text resources that do not belong
 * to the field-level structured-review gateway. */
function PluginTextChangeCard({ targets }: {
  readonly targets: readonly TextPatchTarget[];
}): React.JSX.Element {
  const items = targets.map(target => ({
    id: target.changeId ?? target.path,
    identity: target.path,
    label: target.name ?? target.path,
    onOpen: () => openSourceLink(target.path),
    ...(target.stats ? { stats: target.stats } : {}),
  }));
  const stats = items.length > 0 && items.every(item => item.stats)
    ? items.reduce((sum, item) => ({
        additions: sum.additions + item.stats!.additions,
        deletions: sum.deletions + item.stats!.deletions,
      }), { additions: 0, deletions: 0 })
    : undefined;
  return <AgentChangeContribution ariaLabel="文本资源变更" {...(stats ? { stats } : {})} items={items} />;
}

export function AgentTextChangeCard({ content, conversationId }: {
  readonly content: string;
  readonly conversationId?: string;
}): React.JSX.Element | null {
  const targets = useMemo(() => textPatchTargets(content), [content]);
  useEffect(() => {
    if (targets.length)
      notifyTextPatchesChanged();
  }, [targets]);

  const { statuses: initialStatuses, pendingChecks } = useMemo(() => classifyTargetsSync(targets), [targets]);
  const [resolvedStatuses, setResolvedStatuses] = useState<ReadonlyMap<string, "structured" | "plugin-text">>(() => new Map());

  useEffect(() => {
    if (pendingChecks.length === 0) return;
    let active = true;
    void Promise.all(
      pendingChecks.map(async ({ key, promise }) => {
        try {
          const owned = await promise;
          return [key, owned ? "structured" : "plugin-text"] as const;
        } catch {
          return [key, "structured"] as const;
        }
      }),
    ).then(entries => {
      if (!active) return;
      setResolvedStatuses(new Map(entries));
    });
    return () => {
      active = false;
    };
  }, [pendingChecks]);

  if (!targets.length)
    return null;

  const statusOf = (target: TextPatchTarget): TargetSupportStatus | undefined => {
    if (target.status !== "applied" || !target.structuredResource || !target.changeId) return undefined;
    const key = `${target.changeId}:${target.path}`;
    const initial = initialStatuses.get(key);
    return initial === "pending" ? (resolvedStatuses.get(key) ?? "pending") : initial;
  };

  const structured = targets.filter(target => statusOf(target) === "structured");
  const pluginText = targets.filter(target => statusOf(target) === "plugin-text");
  const pendingTargets = targets.filter(target => statusOf(target) === "pending");
  const notes = targets.filter(target => !target.structuredResource && ["applied", "proposed"].includes(target.status) && target.changeId && conversationId);
  const changes = [...new Set(notes.map(target => target.changeId!))];
  const otherTargets = targets.filter(target =>
    !structured.includes(target) && !pluginText.includes(target) && !pendingTargets.includes(target) && !notes.includes(target),
  );
  return <AgentTurnChangeSummary>{otherTargets.length > 0 && <ul>{otherTargets.map(target => <li key={target.path}>
  <span>{typeof target.name === "string" ? target.name : target.path.startsWith("source://") ? "资源" : target.path} · {(target.status === "applied" && target.path.startsWith("source://agents/")) ? "已保存并立即生效" : {
        applied: "执行副本已修改",
        proposed: "笔记待接受",
        failed: "失败",
        unknown: "结果待恢复",
      }[target.status]}</span>
  {(target.status === "failed" || target.status === "unknown") && <p>{target.message}</p>}
  </li>)}</ul>}{structured.length > 0 && <StructuredChangeCard changes={structured.map(target => ({
        changeId: target.changeId!,
        target: { ...target.structuredResource!, path: target.path },
        title: target.name ?? "资源",
      }))}/>}{pluginText.length > 0 && <PluginTextChangeCard targets={pluginText}/>}
  {conversationId && changes.map(changeId => <TextPatchReview key={changeId} conversationId={conversationId} changeId={changeId} presentation="chat" {...(typeof notes.find(target => target.changeId === changeId)?.generation === "number" ? { generation: notes.find(target => target.changeId === changeId)!.generation! } : {})}/>)}</AgentTurnChangeSummary>;
}
