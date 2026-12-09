import {useCallback, useLayoutEffect, useMemo, useRef, useState, type ComponentType, type ReactNode} from "react";
import type {AgentDomainSessionProps} from "@research-assistant/workbench-sdk/agent-presentation";
import type {PluginSessionOwnerBinding} from "@research-assistant/workbench-sdk/activation";
import type {RegisteredPluginView} from "../../../core/runtime/plugins/viewRegistry";
import {getReaderCloseCoordinator} from "../../../core/public/workbench";
import type {RuntimePluginStatus, RuntimePluginWorkbench} from "./runtimePluginWorkbench";
import {RuntimePluginViewBoundary} from "./RuntimePluginViewBoundary";
import {sourceWorkspaceContribution} from "./sourceWorkspaceContribution";

interface Publication {
  readonly binding: PluginSessionOwnerBinding;
  readonly token: object;
}
export interface RuntimeWritingRole {
  readonly registration: RegisteredPluginView | undefined;
  readonly binding: PluginSessionOwnerBinding | undefined;
  readonly Session: ComponentType<AgentDomainSessionProps> | undefined;
  readonly host: ReactNode;
  readonly readBinding: (registration: RegisteredPluginView) => PluginSessionOwnerBinding | undefined;
}
const ignoreFailure = () => undefined;

/** Every explicitly declared owner retains its own scope. The original writing
 * session selection remains on the first source role until it is migrated. */
export function useRuntimeWritingRole(workbench: RuntimePluginWorkbench | undefined,
  views: readonly RegisteredPluginView[], statuses: readonly RuntimePluginStatus[]): RuntimeWritingRole {
  const selected = sourceWorkspaceContribution(views, statuses, "editor");
  const registration = (selected?.editor ?? selected?.writing) ? selected : undefined;
  const [publications, setPublications] = useState<ReadonlyMap<RegisteredPluginView, Publication>>(() => new Map());
  const current = useRef(new Map<RegisteredPluginView, Publication>());
  const readBinding = useCallback((registered: RegisteredPluginView) => {
    if (!workbench?.views.getSnapshot().includes(registered)) return undefined;
    return current.current.get(registered)?.binding;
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
      throw Object.assign(new Error(`plugin_writing_binding_invalid: ${registered.pluginId} / ${registered.id}`), {code: "plugin_writing_binding_invalid"});
    const value: Publication = {binding, token: {}};
    current.current.set(registered, value);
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
  const runtimeFailed = useCallback((registered: RegisteredPluginView) => {
    if (!current.current.has(registered)) return;
    current.current.delete(registered);
    setPublications(previous => {if (!previous.has(registered)) return previous; const next = new Map(previous); next.delete(registered); return next;});
  }, []);
  useLayoutEffect(() => {
    const live = new Set(views);
    let changed = false;
    for (const view of current.current.keys()) if (!live.has(view)) {current.current.delete(view); changed = true;}
    if (changed) setPublications(previous => new Map([...previous].filter(([view]) => live.has(view))));
  }, [views]);
  const binding = registration && publications.has(registration) ? readBinding(registration) : undefined;
  const Session = useMemo(() => {
    const Original = (registration?.editor ?? registration?.writing)?.Session, Scope = binding?.Scope;
    if (!registration || !binding || !Original || !Scope || !workbench) return undefined;
    const recover = async () => {
      const available = () => readBinding(registration) === binding && workbench.getSnapshot()
        .some(status => status.pluginId === registration.pluginId && status.state === "ready");
      if (!available() || !await getReaderCloseCoordinator().prepareAll() || !available())
        throw new Error(`plugin_view_recovery_blocked: ${registration.pluginId} / ${registration.id}`);
    };
    return function BoundWritingSession(props: AgentDomainSessionProps) {
      return <Scope><RuntimePluginViewBoundary registration={registration} viewProps={{active: props.open}}
        renderContent={() => <Original {...props}/>} onFailure={ignoreFailure} onRecover={recover}/></Scope>;
    };
  }, [registration, binding, workbench, readBinding]);
  const owners = views.filter(view => view.sessionOwner !== undefined || view === registration);
  const host = workbench ? owners.map(view => <RuntimeWritingHost key={view.key} registration={view} workbench={workbench}
    ready={statuses.some(status => status.pluginId === view.pluginId && status.state === "ready")}
    onReady={onReady} onFailure={runtimeFailed}/>) : null;
  return {registration, binding, Session, host, readBinding};
}

function RuntimeWritingHost({registration, workbench, ready, onReady, onFailure}: {
  readonly registration: RegisteredPluginView; readonly workbench: RuntimePluginWorkbench; readonly ready: boolean;
  readonly onReady: (registration: RegisteredPluginView, binding: PluginSessionOwnerBinding) => () => void;
  readonly onFailure: (registration: RegisteredPluginView) => void;
}) {
  const [started, setStarted] = useState<RegisteredPluginView>();
  useLayoutEffect(() => {if (ready) setStarted(registration);}, [ready, registration]);
  const publish = useCallback((binding: PluginSessionOwnerBinding) => onReady(registration, binding), [registration, onReady]);
  const recover = useCallback(async () => {
    const available = () => workbench.views.getSnapshot().includes(registration)
      && workbench.getSnapshot().some(status => status.pluginId === registration.pluginId && status.state === "ready");
    if (!available() || !await getReaderCloseCoordinator().prepareAll() || !available())
      throw new Error(`plugin_view_recovery_blocked: ${registration.pluginId} / ${registration.id}`);
  }, [registration, workbench]);
  // An explicit owner starts only when ready. Once mounted it outlives failed or
  // stopping states until its registration is actually withdrawn after close.
  if (registration.sessionOwner && !ready && started !== registration) return null;
  return <RuntimePluginViewBoundary registration={registration} viewProps={{active: false}} onFailure={onFailure} onRecover={recover}
    renderContent={() => <RuntimeWritingMount registration={registration} workbench={workbench} onReady={publish}/>}/>;
}

/** A failed mount cannot publish into a later retry of the same registration. */
function RuntimeWritingMount({registration, workbench, onReady}: {
  readonly registration: RegisteredPluginView; readonly workbench: RuntimePluginWorkbench;
  readonly onReady: (binding: PluginSessionOwnerBinding) => () => void;
}) {
  const mounted = useRef(false);
  useLayoutEffect(() => {mounted.current = true; return () => {mounted.current = false;};}, []);
  const publish = useCallback((binding: PluginSessionOwnerBinding) => mounted.current ? onReady(binding) : ignoreFailure, [onReady]);
  const Runtime = registration.sessionOwner?.Runtime ?? (registration.editor ?? registration.writing)!.Runtime;
  return <Runtime onReady={publish} subscribe={workbench.subscribe}
    isDisabled={() => !workbench.getSnapshot().some(status => status.pluginId === registration.pluginId && status.state === "ready")}/>;
}
