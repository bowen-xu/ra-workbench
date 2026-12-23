import type {
  DictionaryDownloadGateway,
  DictionaryDownloadState,
  DictionaryDownloadStatus,
} from "@research-assistant/core/dictionary";
import { getAppRuntime } from "../runtime/appRuntime";
import { invoke, isDesktopRuntime } from "../runtime/platformCore";
import { listen, type UnlistenFn } from "../runtime/platformEvents";
import { invalidateDictionaryGatewayCaches } from "./dictionaryGateway";
import { notify } from "./notifications";

export const DICTIONARY_DOWNLOAD_TOAST_ID = "dictionary-download";
export const DICTIONARY_PROMPT_TOAST_ID = "dictionary-prompt";
export const DICTIONARY_STATUS_CHANGED_EVENT = "dictionary-status-changed";

const DEFAULT_POLL_INTERVAL_MS = 500;

const EMPTY_DICTIONARY_STATUS: DictionaryDownloadStatus = {
  state: "not_installed",
  source: null,
  installedVersion: null,
  progressPercent: 0,
  downloadedBytes: 0,
  totalBytes: 0,
  processedShards: 0,
  totalShards: 0,
  installedBytes: 0,
  lastError: null,
};

const VALID_STATES = new Set<DictionaryDownloadState>([
  "not_installed",
  "downloading",
  "verifying",
  "extracting",
  "building",
  "ready",
  "cancelled",
  "failed",
]);

export function isDictionaryDownloadActive(state: DictionaryDownloadState | undefined): boolean {
  return state === "downloading" || state === "verifying" || state === "extracting" || state === "building";
}

export function formatDictionaryMb(bytes: number): string {
  const safe = Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
  return `${(safe / (1024 * 1024)).toFixed(1)} MB`;
}

export function dictionaryStageTitle(status: DictionaryDownloadStatus): string {
  const pct = Math.max(0, Math.min(100, Math.round(Number.isFinite(status.progressPercent) ? status.progressPercent : 0)));
  switch (status.state) {
    case "downloading":
      return `正在下载离线词库… ${pct}%`;
    case "verifying":
      return "正在校验离线词库…";
    case "extracting":
      return "正在解压离线词库…";
    case "building":
      return `正在构建本地词库索引… ${pct}%`;
    default:
      return "正在处理离线词库…";
  }
}

export function dictionaryStageDescription(status: DictionaryDownloadStatus): string {
  switch (status.state) {
    case "downloading":
      return status.totalBytes > 0
        ? `${formatDictionaryMb(status.downloadedBytes)} / ${formatDictionaryMb(status.totalBytes)}`
        : "正在连接本地资源服务…";
    case "verifying":
      return "核对文件完整性";
    case "extracting":
      return status.totalShards > 0 && status.processedShards > 0
        ? `解包词库数据（${status.processedShards}/${status.totalShards}）`
        : "解包词库数据";
    case "building":
      return `分片 ${status.processedShards}/${status.totalShards}`;
    default:
      return "";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asNonNegativeNumber(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : fallback;
}

function normalizeDictionaryStatus(raw: unknown): DictionaryDownloadStatus {
  if (!isRecord(raw)) return EMPTY_DICTIONARY_STATUS;
  const state = typeof raw.state === "string" && VALID_STATES.has(raw.state as DictionaryDownloadState)
    ? (raw.state as DictionaryDownloadState)
    : "not_installed";
  const source = raw.source === "local" || raw.source === "bundled" ? raw.source : null;
  const installedVersion = typeof raw.installedVersion === "string" && raw.installedVersion.length > 0
    ? raw.installedVersion
    : null;
  const progressPercent = Math.max(0, Math.min(100, asNonNegativeNumber(raw.progressPercent)));
  return {
    state,
    source,
    installedVersion,
    progressPercent,
    downloadedBytes: asNonNegativeNumber(raw.downloadedBytes),
    totalBytes: asNonNegativeNumber(raw.totalBytes),
    processedShards: Math.trunc(asNonNegativeNumber(raw.processedShards)),
    totalShards: Math.trunc(asNonNegativeNumber(raw.totalShards)),
    installedBytes: asNonNegativeNumber(raw.installedBytes),
    lastError: typeof raw.lastError === "string" && raw.lastError.length > 0 ? raw.lastError : null,
  };
}

function sameStatus(a: DictionaryDownloadStatus, b: DictionaryDownloadStatus): boolean {
  return a.state === b.state
    && a.source === b.source
    && a.installedVersion === b.installedVersion
    && a.progressPercent === b.progressPercent
    && a.downloadedBytes === b.downloadedBytes
    && a.totalBytes === b.totalBytes
    && a.processedShards === b.processedShards
    && a.totalShards === b.totalShards
    && a.installedBytes === b.installedBytes
    && a.lastError === b.lastError;
}

function extractErrorMessage(error: unknown): string {
  if (typeof error === "string" && error.trim().length > 0) return error.trim();
  if (error instanceof Error && error.message.trim().length > 0) return error.message.trim();
  if (isRecord(error) && typeof error.message === "string" && error.message.trim().length > 0) return error.message.trim();
  return "请检查网络连接后重试";
}

export interface DictionaryDownloadCoordinatorOptions {
  readonly pollIntervalMs?: number;
  readonly fetchAsset?: typeof fetch;
}

export interface DisposableDictionaryDownloadGateway extends DictionaryDownloadGateway {
  dispose(): void;
}

/** Single-instance coordinator bridging Core dictionary download IPC/events with AppToaster notifications. */
export function createDictionaryDownloadCoordinator(
  options?: DictionaryDownloadCoordinatorOptions,
): DisposableDictionaryDownloadGateway {
  const pollIntervalMs = options?.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const listeners = new Set<(status: DictionaryDownloadStatus) => void>();
  let currentStatus: DictionaryDownloadStatus = EMPTY_DICTIONARY_STATUS;
  let dismissedPrompt = false;
  let trackingDownload = false;
  let pollTimer: ReturnType<typeof setInterval> | undefined;
  let pollInFlight = false;
  let desktopEventBound = false;
  let desktopUnlisten: UnlistenFn | undefined;
  let disposed = false;

  const emitToListeners = (status: DictionaryDownloadStatus): void => {
    for (const listener of listeners) {
      try {
        listener(status);
      } catch {
        // Isolate listener failures so every subscriber receives lifecycle updates.
      }
    }
  };

  const stopPolling = (): void => {
    if (pollTimer !== undefined) {
      clearInterval(pollTimer);
      pollTimer = undefined;
    }
  };

  const startPolling = (): void => {
    if (disposed || pollTimer !== undefined || !isDesktopRuntime()) return;
    pollTimer = setInterval(() => {
      if (pollInFlight || disposed) return;
      pollInFlight = true;
      void gateway.getStatus().catch(() => undefined).finally(() => {
        pollInFlight = false;
      });
    }, pollIntervalMs);
  };

  const showProgressToast = (status: DictionaryDownloadStatus): void => {
    notify.loading(dictionaryStageTitle(status), {
      id: DICTIONARY_DOWNLOAD_TOAST_ID,
      description: dictionaryStageDescription(status),
      actions: [
        {
          id: "cancel",
          label: "中止",
          onClick: async () => {
            await gateway.cancelDownload();
          },
        },
      ],
    });
  };

  const syncToastForStatus = (next: DictionaryDownloadStatus, wasTracking: boolean): void => {
    if (isDictionaryDownloadActive(next.state)) {
      trackingDownload = true;
      notify.dismiss(DICTIONARY_PROMPT_TOAST_ID);
      showProgressToast(next);
      startPolling();
      return;
    }

    stopPolling();
    if (!wasTracking) return;
    trackingDownload = false;

    if (next.state === "ready") {
      notify.dismiss(DICTIONARY_PROMPT_TOAST_ID);
      notify.success("离线英文词库已就绪", {
        id: DICTIONARY_DOWNLOAD_TOAST_ID,
        description: "文献离线查词与拼写检查已自动恢复。",
      });
    } else if (next.state === "cancelled") {
      notify.info("已中止离线词库下载", {
        id: DICTIONARY_DOWNLOAD_TOAST_ID,
      });
    } else if (next.state === "failed") {
      notify.error("离线词库下载失败", {
        id: DICTIONARY_DOWNLOAD_TOAST_ID,
        description: next.lastError ?? "请检查网络连接后重试",
        actions: [
          {
            id: "retry",
            label: "重试",
            onClick: async () => {
              await gateway.startDownload();
            },
          },
        ],
      });
    }
  };

  const applyStatus = (
    raw: unknown,
    applyOptions?: { readonly markTracking?: boolean; readonly forceEmit?: boolean },
  ): DictionaryDownloadStatus => {
    const normalized = normalizeDictionaryStatus(raw);
    const previousState = currentStatus.state;
    const wasTracking = trackingDownload || Boolean(applyOptions?.markTracking);
    const changed = !sameStatus(currentStatus, normalized);
    currentStatus = normalized;
    if (previousState !== normalized.state && (previousState === "ready" || normalized.state === "ready")) {
      invalidateDictionaryGatewayCaches();
    }
    syncToastForStatus(normalized, wasTracking);
    if (changed || applyOptions?.forceEmit) {
      emitToListeners(normalized);
    }
    return normalized;
  };

  const ensureDesktopEventListener = (): void => {
    if (disposed || desktopEventBound || !isDesktopRuntime()) return;
    desktopEventBound = true;
    void listen<DictionaryDownloadStatus>(DICTIONARY_STATUS_CHANGED_EVENT, event => {
      if (disposed) return;
      applyStatus(event.payload);
    }).then(
      unlisten => {
        if (disposed) {
          unlisten();
        } else {
          desktopUnlisten = unlisten;
        }
      },
      () => {
        desktopEventBound = false;
      },
    );
  };

  const gateway: DisposableDictionaryDownloadGateway = {
    async getStatus(): Promise<DictionaryDownloadStatus> {
      if (isDesktopRuntime()) {
        ensureDesktopEventListener();
        const raw = await invoke<DictionaryDownloadStatus>("get_dictionary_status", {});
        return applyStatus(raw);
      }
      const fetcher = options?.fetchAsset ?? globalThis.fetch;
      try {
        const response = await fetcher("/dictionary/ecdict-v2/manifest.json");
        if (response.ok) {
          return applyStatus({
            ...EMPTY_DICTIONARY_STATUS,
            state: "ready",
            source: "bundled",
            installedVersion: "ecdict-v2",
            progressPercent: 100,
          });
        }
      } catch {
        // Browser preview without prepared dictionary assets reports not_installed.
      }
      return applyStatus(EMPTY_DICTIONARY_STATUS);
    },

    async startDownload(): Promise<DictionaryDownloadStatus> {
      notify.dismiss(DICTIONARY_PROMPT_TOAST_ID);
      trackingDownload = true;

      if (isDesktopRuntime()) {
        ensureDesktopEventListener();
        if (!isDictionaryDownloadActive(currentStatus.state)) {
          notify.loading("正在下载离线词库… 0%", {
            id: DICTIONARY_DOWNLOAD_TOAST_ID,
            description: "正在连接本地资源服务…",
            actions: [
              {
                id: "cancel",
                label: "中止",
                onClick: async () => {
                  await gateway.cancelDownload();
                },
              },
            ],
          });
          startPolling();
        }
        try {
          const result = await invoke<DictionaryDownloadStatus>("download_dictionary", {});
          return applyStatus(result, { markTracking: true });
        } catch (error) {
          try {
            const latest = normalizeDictionaryStatus(await invoke<DictionaryDownloadStatus>("get_dictionary_status", {}));
            if (latest.state === "failed" || latest.state === "cancelled" || latest.state === "ready") {
              return applyStatus(latest, { markTracking: true });
            }
          } catch {
            // Fall back to synthesized failed status below.
          }
          return applyStatus(
            {
              ...currentStatus,
              state: "failed",
              lastError: extractErrorMessage(error),
            },
            { markTracking: true },
          );
        }
      }

      const browserStatus = await gateway.getStatus();
      if (browserStatus.state === "ready") {
        return applyStatus(browserStatus, { markTracking: true });
      }
      return applyStatus(
        {
          ...EMPTY_DICTIONARY_STATUS,
          state: "failed",
          lastError: "浏览器预览模式不支持自动下载词库，请在桌面端下载或先本地准备词库。",
        },
        { markTracking: true },
      );
    },

    async cancelDownload(): Promise<boolean> {
      if (!isDesktopRuntime()) return false;
      ensureDesktopEventListener();
      const cancelled = Boolean(await invoke<boolean>("cancel_dictionary_download", {}));
      if (cancelled) {
        void gateway.getStatus().catch(() => undefined);
      }
      return cancelled;
    },

    async deleteDictionary(): Promise<DictionaryDownloadStatus> {
      if (!isDesktopRuntime()) {
        invalidateDictionaryGatewayCaches();
        return applyStatus(EMPTY_DICTIONARY_STATUS);
      }
      ensureDesktopEventListener();
      const next = await invoke<DictionaryDownloadStatus>("delete_dictionary_assets", {});
      invalidateDictionaryGatewayCaches();
      return applyStatus(next);
    },

    subscribeStatus(listener: (status: DictionaryDownloadStatus) => void): () => void {
      listeners.add(listener);
      if (isDesktopRuntime()) {
        ensureDesktopEventListener();
      }
      return () => {
        listeners.delete(listener);
      };
    },

    async promptDownload(reason?: "lookup" | "spellcheck" | "settings"): Promise<void> {
      const status = await gateway.getStatus();
      if (status.state === "ready") {
        emitToListeners(status);
        return;
      }
      if (isDictionaryDownloadActive(status.state)) {
        showProgressToast(status);
        notify.showHidden();
        return;
      }
      if (dismissedPrompt && reason !== "settings") {
        return;
      }
      notify.info("需要下载离线英文词库", {
        id: DICTIONARY_PROMPT_TOAST_ID,
        duration: 10_000,
        description: "离线查词与拼写检查依赖本地词库（ecdict-v2），将从本地资源服务按需下载约 151 MB，不占用安装包体积。",
        actions: [
          {
            id: "download",
            label: "立即下载",
            onClick: async () => {
              notify.dismiss(DICTIONARY_PROMPT_TOAST_ID);
              await gateway.startDownload();
            },
          },
          {
            id: "later",
            label: "暂不",
            onClick: () => {
              dismissedPrompt = true;
              notify.dismiss(DICTIONARY_PROMPT_TOAST_ID);
            },
          },
        ],
      });
    },

    dispose(): void {
      disposed = true;
      stopPolling();
      desktopUnlisten?.();
      desktopUnlisten = undefined;
      desktopEventBound = false;
      listeners.clear();
    },
  };

  return gateway;
}

let cachedCoordinator: DisposableDictionaryDownloadGateway | undefined;

export function getDictionaryDownloadGateway(): DictionaryDownloadGateway {
  const override = getAppRuntime().gateways.getDictionaryDownloadGateway;
  if (override) return override;
  cachedCoordinator ??= createDictionaryDownloadCoordinator();
  return cachedCoordinator;
}

export function resetDictionaryDownloadCoordinatorForTests(): void {
  cachedCoordinator?.dispose();
  cachedCoordinator = undefined;
}
