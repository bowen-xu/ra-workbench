import {
  createRuntimeAgentGateway,
  getAppRuntime,
  hasPlatformCapabilities,
  resolveRuntimeAgentGateway,
  runtimeAgentGateway,
} from "../../runtime/appRuntime";
import {
  NATIVE_PREVIEW_OWNER_CAPABILITY,
  resolveOrRecoverPreviewOwnerIntent,
} from "../../runtime/nativePreviewOwnerIntent";
import { invoke, isDesktopRuntime } from "../../runtime/platformCore";
import { listen } from "../../runtime/platformEvents";
import { invokeDesktopHistoryWait } from "../desktopHistoryWait";

export {
  createRuntimeAgentGateway,
  hasPlatformCapabilities,
  listen,
  resolveRuntimeAgentGateway,
  runtimeAgentGateway,
};

export async function invokeAgent(
  command: string,
  args: Record<string, unknown>,
  options?: { signal?: AbortSignal },
): Promise<unknown> {
  const runtime = getAppRuntime();
  if (runtime.mode === "preview") {
    if (!runtime.invoke) {
      throw new Error(`预览未覆盖平台调用：${command}`);
    }
    const previewOwnerIntent = runtime.nativeAgentPreview?.bootstrap.supported.includes(
      NATIVE_PREVIEW_OWNER_CAPABILITY,
    )
      ? await resolveOrRecoverPreviewOwnerIntent(
          runtime.nativeAgentPreview,
          runtime.storage,
          command,
          args,
        )
      : undefined;
    return previewOwnerIntent
      ? runtime.invoke(command, args, { ...options, previewOwnerIntent })
      : options
        ? runtime.invoke(command, args, options)
        : runtime.invoke(command, args);
  }
  if (!isDesktopRuntime()) {
    throw new Error("共享 Agent 会话需要桌面应用");
  }
  if (command === "agent_wait_for_history" && options?.signal) {
    return invokeDesktopHistoryWait(invoke, args, options.signal);
  }
  return invoke(command, args);
}

export async function invokeAgentCommand(
  command: string,
  args: Record<string, unknown>,
  options?: { signal?: AbortSignal },
): Promise<unknown> {
  return invokeAgent(command, args, options);
}

export function invokePlatformCommand<T = unknown>(
  command: string,
  args?: Record<string, unknown>,
): Promise<T> {
  return invoke<T>(command, args);
}

export function listenPlatformEvent<T>(
  event: string,
  receive: (event: { readonly payload: T }) => void,
): Promise<() => void> {
  return listen<T>(event, receive);
}
