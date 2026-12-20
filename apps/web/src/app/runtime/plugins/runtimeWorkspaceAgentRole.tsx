import {useCallback, useLayoutEffect, useMemo, useRef, useState, type ComponentType, type ReactNode} from "react";
import type {AgentDomainSessionProps} from "@research-assistant/workbench-sdk/agent-presentation";
import type {PluginSessionOwnerBinding} from "@research-assistant/workbench-sdk/activation";
import type {RegisteredPluginView} from "../../../core/runtime/plugins/viewRegistry";
import {getReaderCloseCoordinator} from "../../../core/public/workbench";
import type {RuntimePluginStatus, RuntimePluginWorkbench} from "./runtimePluginWorkbench";
import {RuntimePluginViewBoundary, type RuntimePluginViewFailure} from "./RuntimePluginViewBoundary";
import {sourceWorkspaceContribution} from "./sourceWorkspaceContribution";

interface Publication {
  readonly binding: PluginSessionOwnerBinding;
  readonly token: object;
}
export interface RuntimeWorkspaceAgentFailure {
  readonly code?: string;
  readonly message: string;
}
export interface RuntimeWorkspaceAgentRole {
  readonly registration: RegisteredPluginView | undefined;
  readonly binding: PluginSessionOwnerBinding | undefined;
  readonly Session: ComponentType<AgentDomainSessionProps> | undefined;
  readonly host: ReactNode;
  readonly readBinding: (registration: RegisteredPluginView) => PluginSessionOwnerBinding | undefined;
  readonly readFailure: (registration: RegisteredPluginView) => RuntimeWorkspaceAgentFailure | undefined;
  readonly retry: (registration: RegisteredPluginView) => Promise<void>;
}
const ignoreFailure = () => undefined;

function formatWorkspaceAgentFailure(issue: RuntimePluginViewFailure): RuntimeWorkspaceAgentFailure {
  const parts = [
    issue.code,
    `pluginId=${issue.pluginId}`,
    `viewId=${issue.viewId}`,
    `cause=${issue.cause}`,
    ...(issue.sourceCode ? [`code=${issue.sourceCode}`] : []),
    ...(issue.requestId ? [`requestId=${issue.requestId}`] : []),
    ...(issue.turnId ? [`turnId=${issue.turnId}`] : []),
    ...(issue.operationId ? [`operationId=${issue.operationId}`] : []),
    ...(issue.taskId ? [`taskId=${issue.taskId}`] : []),
    ...(issue.httpStatus === undefined ? [] : [`HTTP=${issue.httpStatus}`]),
  ];
  return Object.freeze({
    code: issue.sourceCode ?? issue.code,
    message: parts.join(" · "),
  });
}

/** Every explicitly declared owner retains its own scope. The original writing
 * session selection remains on the first source role until it is migrated. */
export function useRuntimeWorkspaceAgentRole(workbench: RuntimePluginWorkbench | undefined,
  views: readonly RegisteredPluginView[], statuses: readonly RuntimePluginStatus[]): RuntimeWorkspaceAgentRole {
  const selected = sourceWorkspaceContribution(views, statuses, "editor");
  const registration = selected?.editor ? selected : undefined;
  const [publications, setPublications] = useState<ReadonlyMap<RegisteredPluginView, Publication>>(() => new Map());
  const [, setFailures] = useState<ReadonlyMap<RegisteredPluginView, RuntimeWorkspaceAgentFailure>>(() => new Map());
  const [retryGenerations, setRetryGenerations] = useState<ReadonlyMap<RegisteredPluginView, number>>(() => new Map());
  const current = useRef(new Map<RegisteredPluginView, Publication>());
  const currentFailures = useRef(new Map<RegisteredPluginView, RuntimeWorkspaceAgentFailure>());
  const readBinding = useCallback((registered: RegisteredPluginView) => {
    if (!workbench?.views.getSnapshot().includes(registered)) return undefined;
    return current.current.get(registered)?.binding;
  }, [workbench]);
  const readFailure = useCallback((registered: RegisteredPluginView) => {
    if (!workbench?.views.getSnapshot().includes(registered)) return undefined;
    return currentFailures.current.get(registered);
  }, [workbench]);
  const onReady = useCallback((registered: RegisteredPluginView, binding: PluginSessionOwnerBinding): (() => void) => {
    if (!workbench?.views.getSnapshot().includes(registered)) return ignoreFailure;
    const scope: unknown = binding?.Scope;
    const validScope = typeof scope === "function" || (registered.sessionOwner !== undefined
      && typeof scope === "object" && scope !== null && "$$typeof" in scope
      && (scope.$$typeof === Symbol.for("react.memo") || scope.$$typeof === Symbol.for("react.forward_ref")));
    if (!binding || typeof binding !== "object" || Reflect.ownKeys(binding).length !== 2
      || Reflect.ownKeys(binding).some(key => key !== "Scope" && key !== "prepareClose")
      || !validScope || typeof binding.prepareClose !== "function")
      throw Object.assign(new Error(`plugin_workspace_agent_binding_invalid: ${registered.pluginId} / ${registered.id}`), {code: "plugin_workspace_agent_binding_invalid"});
    const value: Publication = {binding, token: {}};
    current.current.set(registered, value);
    if (currentFailures.current.delete(registered)) {
      setFailures(previous => {
        if (!previous.has(registered)) return previous;
        const next = new Map(previous); next.delete(registered); return next;
      });
    }
    setPublications(previous => new Map(previous).set(registered, value));
    return () => {
      if (current.current.get(registered)?.token !== value.token) return;
      current.current.delete(registered);
      setPublications(previous => {
        if (previous.get(registered)?.token !== value.token) return previous;
        const next = new Map(previous); next.delete(registered); return next;
      });
    };
  }, [workbench]);
  const runtimeFailed = useCallback((registered: RegisteredPluginView, issue: RuntimePluginViewFailure) => {
    const described = formatWorkspaceAgentFailure(issue);
    currentFailures.current.set(registered, described);
    setFailures(previous => new Map(previous).set(registered, described));
    if (!current.current.has(registered)) return;
    current.current.delete(registered);
    setPublications(previous => {if (!previous.has(registered)) return previous; const next = new Map(previous); next.delete(registered); return next;});
  }, []);
  const retry = useCallback(async (registered: RegisteredPluginView): Promise<void> => {
    const available = () => Boolean(workbench)
      && workbench!.views.getSnapshot().includes(registered)
      && workbench!.getSnapshot().some(status => status.pluginId === registered.pluginId && status.state === "ready");
    if (!available() || !await getReaderCloseCoordinator().prepareScope({kind: "plugin", pluginId: registered.pluginId}) || !available())
      throw new Error(`plugin_view_recovery_blocked: ${registered.pluginId} / ${registered.id}`);
    currentFailures.current.delete(registered);
    setFailures(previous => {
      if (!previous.has(registered)) return previous;
      const next = new Map(previous); next.delete(registered); return next;
    });
    setRetryGenerations(previous => new Map(previous).set(registered, (previous.get(registered) ?? 0) + 1));
  }, [workbench]);
  useLayoutEffect(() => {
    const live = new Set(views);
    let publicationsChanged = false;
    for (const view of current.current.keys()) if (!live.has(view)) {current.current.delete(view); publicationsChanged = true;}
    if (publicationsChanged) setPublications(previous => new Map([...previous].filter(([view]) => live.has(view))));
    let failuresChanged = false;
    for (const view of currentFailures.current.keys()) if (!live.has(view)) {currentFailures.current.delete(view); failuresChanged = true;}
    if (failuresChanged) setFailures(previous => new Map([...previous].filter(([view]) => live.has(view))));
    setRetryGenerations(previous => {
      let stale = false;
      for (const view of previous.keys()) if (!live.has(view)) {stale = true; break;}
      return stale ? new Map([...previous].filter(([view]) => live.has(view))) : previous;
    });
  }, [views]);
  const binding = registration && publications.has(registration) ? readBinding(registration) : undefined;
  const Session = useMemo(() => {
    const Original = registration?.editor?.Session, Scope = binding?.Scope;
    if (!registration || !binding || !Original || !Scope || !workbench) return undefined;
    const recover = async () => {
      const available = () => readBinding(registration) === binding && workbench.getSnapshot()
        .some(status => status.pluginId === registration.pluginId && status.state === "ready");
      if (!available() || !await getReaderCloseCoordinator().prepareScope({kind: "plugin", pluginId: registration.pluginId}) || !available())
        throw new Error(`plugin_view_recovery_blocked: ${registration.pluginId} / ${registration.id}`);
    };
    return function BoundWorkspaceSession(props: AgentDomainSessionProps) {
      return <Scope><RuntimePluginViewBoundary registration={registration} viewProps={{active: props.open}}
        renderContent={() => <Original {...props}/>} onFailure={ignoreFailure} onRecover={recover}/></Scope>;
    };
  }, [registration, binding, workbench, readBinding]);
  const owners = views.filter(view => view.sessionOwner !== undefined || view === registration);
  const host = workbench ? owners.map(view => <RuntimeWorkspaceAgentHost
    key={`${view.key}:${retryGenerations.get(view) ?? 0}`}
    registration={view} workbench={workbench}
    ready={statuses.some(status => status.pluginId === view.pluginId && status.state === "ready")}
    onReady={onReady} onFailure={runtimeFailed}/>) : null;
  return {registration, binding, Session, host, readBinding, readFailure, retry};
}

function RuntimeWorkspaceAgentHost({registration, workbench, ready, onReady, onFailure}: {
  readonly registration: RegisteredPluginView; readonly workbench: RuntimePluginWorkbench; readonly ready: boolean;
  readonly onReady: (registration: RegisteredPluginView, binding: PluginSessionOwnerBinding) => () => void;
  readonly onFailure: (registration: RegisteredPluginView, failure: RuntimePluginViewFailure) => void;
}) {
  const [started, setStarted] = useState<RegisteredPluginView>();
  useLayoutEffect(() => {if (ready) setStarted(registration);}, [ready, registration]);
  const publish = useCallback((binding: PluginSessionOwnerBinding) => onReady(registration, binding), [registration, onReady]);
  const recover = useCallback(async () => {
    const available = () => workbench.views.getSnapshot().includes(registration)
      && workbench.getSnapshot().some(status => status.pluginId === registration.pluginId && status.state === "ready");
    if (!available() || !await getReaderCloseCoordinator().prepareScope({kind: "plugin", pluginId: registration.pluginId}) || !available())
      throw new Error(`plugin_view_recovery_blocked: ${registration.pluginId} / ${registration.id}`);
  }, [registration, workbench]);
  // An explicit owner starts only when ready. Once mounted it outlives failed or
  // stopping states until its registration is actually withdrawn after close.
  if (registration.sessionOwner && !ready && started !== registration) return null;
  return <RuntimePluginViewBoundary registration={registration} viewProps={{active: false}} onFailure={onFailure} onRecover={recover}
    renderContent={() => <RuntimeWorkspaceAgentMount registration={registration} workbench={workbench} onReady={publish}/>}/>;
}

/** A failed mount cannot publish into a later retry of the same registration. */
function RuntimeWorkspaceAgentMount({registration, workbench, onReady}: {
  readonly registration: RegisteredPluginView; readonly workbench: RuntimePluginWorkbench;
  readonly onReady: (binding: PluginSessionOwnerBinding) => () => void;
}) {
  const mounted = useRef(false);
  useLayoutEffect(() => {mounted.current = true; return () => {mounted.current = false;};}, []);
  const publish = useCallback((binding: PluginSessionOwnerBinding) => mounted.current ? onReady(binding) : ignoreFailure, [onReady]);
  const Runtime = registration.sessionOwner?.Runtime ?? registration.editor!.Runtime;
  return <Runtime onReady={publish} subscribe={workbench.subscribe}
    isDisabled={() => !workbench.getSnapshot().some(status => status.pluginId === registration.pluginId && status.state === "ready")}/>;
}
