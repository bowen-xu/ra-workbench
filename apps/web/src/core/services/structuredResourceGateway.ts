import { listen } from "../runtime/platformEvents";
import type { AiEvidenceItem } from "@research-assistant/core/ai";
import type {
  StructuredHistoryRequest,
  StructuredLegacyImport,
  StructuredResource,
  StructuredResourceWrite,
  StructuredReviewRequest,
  StructuredStartupImport,
  StructuredStartupImportResult,
  StructuredTemplateBinding,
  StructuredValidationOrigin,
  StructuredWriteResult,
} from "@research-assistant/core/structured-resources";
import { resolveAppGateway } from "../runtime/appRuntime";
import { getOptionalCapability } from "../public/domainCapabilities";
import { nativeDiagnosticIdentity, nativeDiagnosticPackageKey } from "./nativeDataDiagnostic";

export type StructuredResourceEvidence = AiEvidenceItem & {
  readonly fieldIds?: readonly string[];
};

export interface StructuredResourceGateway {
  supportsTarget?(target: {
    readonly resourceId: string;
    readonly path?: string;
  }): boolean | Promise<boolean>;
  subscribeChanges?(changed: (change: {
    resourceId: string;
    ownerId: string | null;
  }) => void): Promise<() => void>;
  createTemplate(title: string, requestId: string): Promise<StructuredResource>;
  list(ownerId?: string): Promise<readonly StructuredResource[]>;
  get(resourceId: string): Promise<StructuredResource>;
  getSources(resourceId: string): Promise<readonly StructuredResourceEvidence[]>;
  getVersion(resourceId: string, revision: number): Promise<StructuredResource>;
  write(draft: StructuredResourceWrite): Promise<StructuredWriteResult>;
  review(draft: StructuredReviewRequest): Promise<StructuredResource>;
  restoreHistory(draft: StructuredHistoryRequest): Promise<StructuredResource>;
  bindTemplate(draft: StructuredTemplateBinding): Promise<StructuredResource>;
  importLegacy(draft: StructuredLegacyImport): Promise<readonly StructuredResource[]>;
  importStartup(draft: StructuredStartupImport): Promise<StructuredStartupImportResult>;
}

const CHANGE_EVENT = "research-assistant:structured-resource-changed";
const EMPTY_STARTUP: StructuredStartupImportResult = {
  ownerIds: [],
  importedOwnerCount: 0,
  importedTemplateCount: 0,
};

function safeValidationOrigin(value: unknown): StructuredValidationOrigin | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const origin = value as Record<string, unknown>, keys = Reflect.ownKeys(origin), prototype = Object.getPrototypeOf(origin);
  if ((prototype !== Object.prototype && prototype !== null) || keys.length !== 4
    || !["requestId", "packageKey", "instanceId", "nativeRequestId"].every(key => Object.hasOwn(origin, key))) return undefined;
  const coreId = nativeDiagnosticIdentity(origin.requestId), packageKey = nativeDiagnosticPackageKey(origin.packageKey);
  const instanceId = nativeDiagnosticIdentity(origin.instanceId), nativeRequestId = nativeDiagnosticIdentity(origin.nativeRequestId);
  if (coreId === undefined || packageKey === undefined || instanceId === undefined || nativeRequestId === undefined) return undefined;
  return {requestId: coreId, packageKey, instanceId, nativeRequestId};
}

/** Safe suffix for the existing validation error surface, including typed
 * preview ports. Dispatch binding remains the gateway's responsibility. */
export function structuredWriteValidationDiagnostic(result: StructuredWriteResult): string {
  const origin = result.status === "invalid" ? safeValidationOrigin(result.validationOrigin) : undefined;
  return origin ? Object.entries(origin).map(([key, value]) => `${key}=${value}`).join(" · ") : "";
}

function optionalProvider(): StructuredResourceGateway | undefined {
  return getOptionalCapability<StructuredResourceGateway>("source.structuredResources", 1);
}

function requireProvider(): StructuredResourceGateway {
  const provider = optionalProvider();
  if (provider !== undefined) return provider;
  throw Object.assign(new Error("结构化资源能力不可用，请启用对应插件。"), { code: "capability_unavailable" });
}

const native: StructuredResourceGateway = {
  supportsTarget: (target) => {
    const provider = optionalProvider();
    if (!provider) return false;
    return provider.supportsTarget ? provider.supportsTarget(target) : true;
  },
  subscribeChanges: async (changed) => {
    const cleanups: (() => void)[] = [];
    const provider = optionalProvider();
    if (provider?.subscribeChanges) {
      cleanups.push(await provider.subscribeChanges(changed));
    } else if (typeof window !== "undefined") {
      const handler = (event: Event) => {
        const detail = (event as CustomEvent<{resourceId: string; ownerId: string | null}>).detail;
        if (detail && typeof detail.resourceId === "string") {
          changed({resourceId: detail.resourceId, ownerId: detail.ownerId ?? null});
        }
      };
      window.addEventListener(CHANGE_EVENT, handler);
      cleanups.push(() => window.removeEventListener(CHANGE_EVENT, handler));
    }
    try {
      const unlisten = await listen<{resourceId: string; ownerId: string | null}>(CHANGE_EVENT, event => changed(event.payload));
      cleanups.push(unlisten);
    } catch {
      // Non-desktop or event bus unavailable; local CustomEvent listener remains active.
    }
    return () => {
      for (const cleanup of cleanups) cleanup();
    };
  },
  createTemplate: async (title, requestId) => requireProvider().createTemplate(title, requestId),
  list: async (ownerId) => {
    const provider = optionalProvider();
    return provider ? provider.list(ownerId) : [];
  },
  get: async (resourceId) => requireProvider().get(resourceId),
  getSources: async (resourceId) => requireProvider().getSources(resourceId),
  getVersion: async (resourceId, revision) => requireProvider().getVersion(resourceId, revision),
  write: async (draft) => requireProvider().write(draft),
  review: async (draft) => requireProvider().review(draft),
  restoreHistory: async (draft) => requireProvider().restoreHistory(draft),
  bindTemplate: async (draft) => requireProvider().bindTemplate(draft),
  importLegacy: async (draft) => requireProvider().importLegacy(draft),
  importStartup: async (draft) => {
    const provider = optionalProvider();
    return provider ? provider.importStartup(draft) : EMPTY_STARTUP;
  },
};

export function getStructuredResourceGateway(): StructuredResourceGateway {
  return resolveAppGateway("getStructuredResourceGateway", native);
}
