import {getAppRuntime} from "../appRuntime";

/** Services that activated plugins offer under a declared capability. Consumers
 * name the capability and never the plugin behind it. */
interface Provider {
  readonly runtime: ReturnType<typeof getAppRuntime>;
  readonly service: object;
  readonly available: () => boolean;
}
export interface CapabilityServiceProvision {
  readonly id: string;
  readonly version: number;
  readonly pluginId: string;
  readonly packageKey: string | undefined;
  readonly service: object;
  readonly available: () => boolean;
}
export class CapabilityServiceError extends Error {
  constructor(readonly code: "plugin_capability_conflict" | "plugin_capability_invalid" | "plugin_capability_ended",
    readonly capability: string, readonly pluginId: string, readonly packageKey?: string) {
    super(`${code}: ${capability} / ${pluginId}`); this.name = "CapabilityServiceError";
  }
}
const providers = new Map<string, Provider>();
/** Inventories Core merges instead of choosing one owner. Each provider keeps its own
 * projects; Core routes a project to the provider that lists it. */
const mergedProviders = new Map<string, {readonly pluginId: string; readonly provider: Provider}[]>();
const MERGED_CAPABILITIES: ReadonlySet<string> = new Set(["project.sources@1", "note.embeds@1", "note.catalog-sources@1", "note.editor-extensions@1"]);
const address = (id: string, version: number): string => `${id}@${version}`;
const live = (provider: Provider): boolean => provider.runtime === getAppRuntime() && provider.available();
const listeners = new Set<() => void>();
let revision = 0;
let activationTrigger: ((capabilityId: string) => void) | undefined;
const activationCheckers = new Set<{
  readonly runtime: ReturnType<typeof getAppRuntime>;
  readonly isActivating: (capabilityId: string) => boolean;
}>();
/** Optional host hook notified when a consumer reads a capability so deferred
 * plugins declaring `onCapability:<id>` can activate on demand. */
export function setCapabilityActivationTrigger(trigger: ((capabilityId: string) => void) | undefined): () => void {
  activationTrigger = trigger;
  return () => { if (activationTrigger === trigger) activationTrigger = undefined; };
}
/** Registers a runtime-scoped predicate reporting whether any plugin providing
 * or activated by `capabilityId` is currently activating asynchronously. */
export function registerCapabilityActivationChecker(isActivating: (capabilityId: string) => boolean): () => void {
  const entry = {runtime: getAppRuntime(), isActivating};
  activationCheckers.add(entry);
  return () => { activationCheckers.delete(entry); };
}
/** Reports whether a capability consumer should wait for an in-flight plugin
 * activation instead of immediately presenting a provider-unavailable state. */
export function isCapabilityActivating(capabilityId: string): boolean {
  const runtime = getAppRuntime();
  for (const entry of activationCheckers) {
    if (entry.runtime === runtime && entry.isActivating(capabilityId)) return true;
  }
  return false;
}
/** Reports that a capability was offered or withdrawn. Liveness also follows its
 * plugin's state, which callers re-read when they are notified. */
export function subscribeCapabilityServices(listener: () => void): () => void {
  listeners.add(listener);
  return () => {listeners.delete(listener);};
}
export function getCapabilityServiceRevision(): number { return revision; }
const publish = (): void => {revision++; for (const listener of [...listeners]) listener();}
/** Notifies capability subscribers when a plugin's liveness transitions
 * (e.g. from `activating` to `ready`), so lazy capability consumers re-read. */
export function notifyCapabilityAvailabilityChanged(): void { publish(); }

const MAX_BIND_DEPTH = 4;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function bindServiceMembers(
  target: object,
  guard: () => void,
  depth = 0,
  seen = new WeakSet<object>(),
): {readonly bound: Record<string, unknown>; readonly count: number} {
  if (depth > MAX_BIND_DEPTH || seen.has(target)) return {bound: Object.freeze({}), count: 0};
  seen.add(target);
  const entries: [string, unknown][] = [];
  let count = 0;
  for (const [name, value] of Object.entries(target)) {
    if (typeof value === "function") {
      const method = value as (...args: unknown[]) => unknown;
      entries.push([name, async (...args: unknown[]) => {
        guard();
        return await Reflect.apply(method, target, args);
      }]);
      count++;
    } else if (isPlainObject(value)) {
      const nested = bindServiceMembers(value, guard, depth + 1, seen);
      if (nested.count > 0) {
        entries.push([name, nested.bound]);
        count += nested.count;
      }
    }
  }
  return {bound: Object.freeze(Object.fromEntries(entries)), count};
}

/** Binds the finite function members (including plain nested method namespaces)
 * once. A member captured by a consumer rejects after its provider ends, and a
 * later provider never receives it. */
export function provideCapabilityService({id, version, pluginId, packageKey, service, available}: CapabilityServiceProvision): () => void {
  const key = address(id, version), runtime = getAppRuntime(), merged = MERGED_CAPABILITIES.has(key);
  const occupied = merged
    ? (mergedProviders.get(key) ?? []).filter(entry => entry.provider.runtime === runtime && entry.pluginId === pluginId)
    : [providers.get(key)].filter((provider): provider is Provider => provider !== undefined && provider.runtime === runtime);
  if (occupied.length) throw new CapabilityServiceError("plugin_capability_conflict", id, pluginId, packageKey);
  const isCurrent = () => live(provider) && (merged ? mergedProviders.get(key)?.some(entry => entry.provider === provider) : providers.get(key) === provider);
  const {bound, count} = bindServiceMembers(service, () => {
    if (!isCurrent()) throw new CapabilityServiceError("plugin_capability_ended", id, pluginId, packageKey);
  });
  if (count === 0) throw new CapabilityServiceError("plugin_capability_invalid", id, pluginId, packageKey);
  const provider: Provider = {runtime, service: bound, available};
  if (merged) mergedProviders.set(key, [...(mergedProviders.get(key) ?? []).filter(entry => entry.provider.runtime === runtime), {pluginId, provider}]);
  else providers.set(key, provider);
  publish();
  return () => {
    if (!merged) {if (providers.get(key) === provider) providers.delete(key); publish(); return;}
    const remaining = (mergedProviders.get(key) ?? []).filter(entry => entry.provider !== provider);
    if (remaining.length) mergedProviders.set(key, remaining); else mergedProviders.delete(key);
    publish();
  };
}
/** A merged capability with several owners has no single service; callers list its providers instead. */
export function getCapabilityService<T extends object>(id: string, version: number): T | undefined {
  const key = address(id, version);
  if (MERGED_CAPABILITIES.has(key)) {
    const current = (mergedProviders.get(key) ?? []).filter(entry => live(entry.provider));
    activationTrigger?.(id);
    return current.length === 1 ? current[0]!.provider.service as T : undefined;
  }
  const provider = providers.get(key);
  if (provider && live(provider)) return provider.service as T;
  activationTrigger?.(id);
  return undefined;
}
export interface CapabilityProvider<T extends object> {
  readonly pluginId: string;
  readonly service: T;
}
/** Pure read of live providers for a merged capability without triggering lazy activation. */
export function peekCapabilityProviders<T extends object>(id: string, version: number): readonly CapabilityProvider<T>[] {
  return (mergedProviders.get(address(id, version)) ?? []).filter(entry => live(entry.provider))
    .map(entry => ({pluginId: entry.pluginId, service: entry.provider.service as T}));
}
/** Every live provider of a merged capability, in activation order. */
export function getCapabilityProviders<T extends object>(id: string, version: number): readonly CapabilityProvider<T>[] {
  activationTrigger?.(id);
  return peekCapabilityProviders(id, version);
}
