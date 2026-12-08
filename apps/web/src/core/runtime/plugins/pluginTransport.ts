import type {PluginTransport, PluginTransportErrorCode, PluginTransportRequest, PluginTransportExactRequest, PluginExactJsonValue, PluginTransportSettlement, PluginBackgroundWorkStartRequest, PluginBackgroundWorkWaitRequest, PluginBackgroundWorkTicket} from "@research-assistant/workbench-sdk/transport";
import type {BuiltinCapabilityContract} from "@research-assistant/workbench-sdk";
import {getAppRuntime} from "../appRuntime";
import {invoke, invokeExact} from "../platformCore";

/** The single Core command behind every plugin operation. Core checks the
 * package, its capability and the operation again before anything runs. */
export const PLUGIN_OPERATION_COMMAND = "request_plugin_operation";

export interface HostPluginTransport extends PluginTransport {
  close(): void;
  closeBackgroundWork(): Promise<void>;
  openBackgroundWork(): Promise<void>;
}
export interface PluginTransportOptions {
  readonly pluginId: string;
  /** Absent in previews and static activation: the transport then has no host. */
  readonly packageKey: string | undefined;
  /** Host-owned lifecycle generation. It is not a plugin permission token. */
  readonly backgroundInstanceId?: string;
  readonly capabilities: readonly BuiltinCapabilityContract[];
  /** Throws once the owning instance no longer admits work. */
  readonly admit: () => void;
  readonly isActive: () => boolean;
}

export function createPluginTransport({pluginId, packageKey, backgroundInstanceId, capabilities, admit, isActive}: PluginTransportOptions): HostPluginTransport {
  const runtime = getAppRuntime();
  const dispatch = runtime.mode === "desktop" ? invoke : runtime.nativeAgentPreview ? runtime.invoke : undefined;
  let open = true;
  const listeners = new Set<() => void>();
  function failure(code: PluginTransportErrorCode, message: string, details: Readonly<Record<string, unknown>> = {}): Error {
    return Object.assign(new Error(`${code}：${message}`), {code, pluginId, ...(packageKey === undefined ? {} : {packageKey}), ...details});
  }
  function requireCapability(capability: unknown, operation: unknown): void {
    if (typeof capability !== "string" || typeof operation !== "string")
      throw failure("plugin_transport_payload_invalid", "请求缺少能力或操作名称。");
    if (!capabilities.some(value => value.id === capability && value.version === 1))
      throw failure("plugin_capability_unavailable", `插件未声明 ${capability} v1。`, {capability, operation});
  }
  function requirePayload(payload: unknown): asserts payload is Readonly<Record<string, unknown>> | undefined {
    if (payload === undefined) return;
    if (payload === null || typeof payload !== "object" || Array.isArray(payload) || Object.hasOwn(payload, "packageKey"))
      throw failure("plugin_transport_payload_invalid", "请求内容必须是对象，且不能指定包身份。");
  }
  async function send<TResponse>(capability: string, operation: string, payload: Readonly<Record<string, unknown>> | undefined, requestId?: string): Promise<TResponse> {
    if (getAppRuntime() !== runtime)
      throw failure("plugin_transport_runtime_replaced", "原工作台运行时已替换，未向新数据源重放操作。", {capability, operation});
    if (!dispatch || packageKey === undefined)
      throw failure("plugin_transport_unavailable", "当前工作台未接入插件数据服务。", {capability, operation});
    return await dispatch(PLUGIN_OPERATION_COMMAND, {packageKey, capability, operation, payload: {...payload}, ...(requestId === undefined ? {} : {requestId})}) as TResponse;
  }
  async function sendExact<TResponse extends PluginExactJsonValue>(capability: string, operation: string,
    payload: Readonly<Record<string, PluginExactJsonValue>> | undefined, requestId?: string): Promise<TResponse> {
    if (getAppRuntime() !== runtime)
      throw failure("plugin_transport_runtime_replaced", "原工作台运行时已替换，未向新数据源重放操作。", {capability, operation});
    if (runtime.mode !== "desktop" || packageKey === undefined)
      throw failure("plugin_transport_unavailable", "当前工作台未接入精确 JSON 传输。", {capability, operation});
    return invokeExact<TResponse>(PLUGIN_OPERATION_COMMAND, {packageKey, capability, operation, payload: {...payload},
      valueFormat: "exact-json", ...(requestId === undefined ? {} : {requestId})});
  }
  async function sendBackground<TResponse>(command: string, payload: Readonly<Record<string, unknown>>): Promise<TResponse> {
    if (getAppRuntime() !== runtime) throw failure("plugin_transport_runtime_replaced", "原工作台运行时已替换。");
    if (!dispatch || packageKey === undefined) throw failure("plugin_transport_unavailable", "当前工作台未接入插件后台工作。");
    return await dispatch(command, {packageKey, ...payload}) as TResponse;
  }
  function observe<TResponse>(work: Promise<TResponse>, signal: AbortSignal | undefined, aborted: () => Error): Promise<TResponse> {
    if (!signal) return work;
    return new Promise<TResponse>((resolve, reject) => {
      const abort = () => reject(aborted());
      signal.addEventListener("abort", abort, {once: true});
      void work.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
    });
  }
  function requireOpen(capability?: unknown, operation?: unknown): void {
    if (!open) throw failure("plugin_transport_closed", "插件实例已结束。", {capability, operation});
    admit();
  }
  function requireRequestId(requestId: string | undefined, capability: string, operation: string): void {
    if (requestId !== undefined && (typeof requestId !== "string" || requestId.length === 0 || requestId.length > 128))
      throw failure("plugin_transport_payload_invalid", "请求标识必须是 1 到 128 个字符。", {capability, operation});
  }
  return Object.freeze({
    packageKey: dispatch ? packageKey : undefined,
    async request<TResponse>({capability, operation, payload, requestId, signal}: PluginTransportRequest): Promise<TResponse> {
      requireOpen(capability, operation);
      requireCapability(capability, operation);
      requirePayload(payload);
      requireRequestId(requestId, capability, operation);
      const aborted = () => failure("plugin_transport_aborted", "调用方已停止等待；已接受的操作不会撤销。", {capability, operation});
      if (signal?.aborted) throw aborted();
      return observe(send<TResponse>(capability, operation, payload, requestId), signal, aborted);
    },
    async requestExact<TResponse extends PluginExactJsonValue>({capability, operation, payload, requestId, signal}: PluginTransportExactRequest): Promise<TResponse> {
      requireOpen(capability, operation);
      requireCapability(capability, operation);
      requirePayload(payload);
      requireRequestId(requestId, capability, operation);
      const aborted = () => failure("plugin_transport_aborted", "调用方已停止等待；已接受的操作不会撤销。", {capability, operation});
      if (signal?.aborted) throw aborted();
      return observe(sendExact<TResponse>(capability, operation, payload, requestId), signal, aborted);
    },
    async startBackground({capability, name, requestId, input, signal}: PluginBackgroundWorkStartRequest): Promise<PluginBackgroundWorkTicket> {
      requireOpen(capability, name);
      if (!isActive()) throw failure("plugin_transport_closed", "插件实例正在停用。", {capability, operation: name});
      if (backgroundInstanceId === undefined) throw failure("plugin_transport_unavailable", "当前插件实例未接入后台工作。");
      requireCapability(capability, name);
      requirePayload(input);
      requireRequestId(requestId, capability, name);
      const aborted = () => failure("plugin_transport_aborted", "调用方已停止等待；已接受的操作不会撤销。", {capability, operation: name});
      if (signal?.aborted) throw aborted();
      return observe(sendBackground<PluginBackgroundWorkTicket>("start_plugin_background_work", {instanceId:backgroundInstanceId, capability, name, requestId, input}), signal, aborted);
    },
    async waitBackground<TResponse>({capability, name, workId, signal}: PluginBackgroundWorkWaitRequest): Promise<TResponse> {
      requireOpen(capability, name);
      requireCapability(capability, name);
      requireRequestId(workId, capability, name);
      const aborted = () => failure("plugin_transport_aborted", "调用方已停止等待；已接受的操作不会撤销。", {capability, operation: name});
      if (signal?.aborted) throw aborted();
      return observe(sendBackground<TResponse>("wait_plugin_background_work", {capability, name, workId}), signal, aborted);
    },
    prepareSettlement({capability, operation, requestId}: {readonly capability: string; readonly operation: string; readonly requestId?: string}): PluginTransportSettlement {
      requireOpen(capability, operation);
      requireCapability(capability, operation);
      requireRequestId(requestId, capability, operation);
      let available = true;
      return Object.freeze({
        async settle<TResponse>(payload?: Readonly<Record<string, unknown>>): Promise<TResponse> {
          if (!available) throw failure("plugin_transport_closed", "此收尾操作已使用或放弃。", {capability, operation});
          requirePayload(payload);
          available = false;
          return send<TResponse>(capability, operation, payload, requestId);
        },
        release() {available = false;},
      });
    },
    isActive: () => open && isActive(),
    async closeBackgroundWork() {await sendBackground("close_plugin_background_work", {instanceId:backgroundInstanceId});},
    async openBackgroundWork() {await sendBackground("open_plugin_background_work", {instanceId:backgroundInstanceId});},
    onClose(listener: () => void) {
      if (!open) {listener(); return () => undefined;}
      const owned = () => listener();
      listeners.add(owned);
      return () => {listeners.delete(owned);};
    },
    close() {
      if (!open) return;
      open = false;
      const closing = [...listeners]; listeners.clear();
      const failures: unknown[] = [];
      for (const listener of closing) try {listener();} catch (cause) {failures.push(cause);}
      if (failures.length) throw new AggregateError(failures, "Plugin transport close listeners failed");
    },
  } satisfies HostPluginTransport);
}
