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
const MERGED_CAPABILITIES: ReadonlySet<string> = new Set(["project.sources@1", "note.embeds@1"]);
const address = (id: string, version: number): string => `${id}@${version}`;
const live = (provider: Provider): boolean => provider.runtime === getAppRuntime() && provider.available();
const listeners = new Set<() => void>();
let revision = 0;
let activationTrigger: ((capabilityId: string) => void) | undefined;
/** Optional host hook notified when a consumer reads a capability so deferred
 * plugins declaring `onCapability:<id>` can activate on demand. */
export function setCapabilityActivationTrigger(trigger: ((capabilityId: string) => void) | undefined): () => void {
  activationTrigger = trigger;
  return () => { if (activationTrigger === trigger) activationTrigger = undefined; };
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

/** Binds the finite function members once. A member captured by a consumer
 * rejects after its provider ends, and a later provider never receives it. */
export function provideCapabilityService({id, version, pluginId, packageKey, service, available}: CapabilityServiceProvision): () => void {
  const key = address(id, version), runtime = getAppRuntime(), merged = MERGED_CAPABILITIES.has(key);
  const occupied = merged
    ? (mergedProviders.get(key) ?? []).filter(entry => entry.provider.runtime === runtime && entry.pluginId === pluginId)
    : [providers.get(key)].filter((provider): provider is Provider => provider !== undefined && provider.runtime === runtime);
  if (occupied.length) throw new CapabilityServiceError("plugin_capability_conflict", id, pluginId, packageKey);
  const methods = Object.entries(service).filter((entry): entry is [string, (...args: unknown[]) => unknown] => typeof entry[1] === "function");
  if (methods.length === 0) throw new CapabilityServiceError("plugin_capability_invalid", id, pluginId, packageKey);
  const isCurrent = () => live(provider) && (merged ? mergedProviders.get(key)?.some(entry => entry.provider === provider) : providers.get(key) === provider);
  const bound = Object.freeze(Object.fromEntries(methods.map(([name, method]) => [name, async (...args: unknown[]) => {
    if (!isCurrent()) throw new CapabilityServiceError("plugin_capability_ended", id, pluginId, packageKey);
    return await Reflect.apply(method, service, args);
  }])));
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
/** Every live provider of a merged capability, in activation order. */
export function getCapabilityProviders<T extends object>(id: string, version: number): readonly CapabilityProvider<T>[] {
  activationTrigger?.(id);
  return (mergedProviders.get(address(id, version)) ?? []).filter(entry => live(entry.provider))
    .map(entry => ({pluginId: entry.pluginId, service: entry.provider.service as T}));
}
