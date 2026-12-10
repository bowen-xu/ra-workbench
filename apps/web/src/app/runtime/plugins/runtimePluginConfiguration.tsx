import type {PluginConfiguration} from "../../../core/contracts/configuration";
import {ConfigurationError, createPluginConfigurations, type ConfigurationRegistration} from "../../../core/configuration/configuration";
import type {LoadedRuntimePlugin} from "../../../core/runtime/plugins/loader";

type ConfigurationStorage = ConfigurationRegistration["storage"][string];
type ConfigurationSetting = ConfigurationRegistration["declaration"]["settings"][number];

/** Physical compatibility boundary, not an owner/setting routing table. Legacy
 * plugin keys share the old workspace namespace without owner metadata; Core
 * reserved keys and malformed/arbitrary namespaces are never admitted. */
const legacyPrefix = "research-assistant:workspace.v1:";
const legacySlugPattern = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)+$/u;
const coreReservedWorkspaceKeys = new Set([
  "location", "note-tabs", "text-tabs", "chat-open", "chat-list-open", "chat-pinned", "settings-page", "settings-query",
]);

function isAllowedLegacyApplication(address: string): boolean {
  if (!address.startsWith(legacyPrefix)) return false;
  const slug = address.slice(legacyPrefix.length);
  return legacySlugPattern.test(slug) && !coreReservedWorkspaceKeys.has(slug);
}

function isAllowedLegacyResourcePrefix(address: string): boolean {
  if (!address.startsWith(legacyPrefix) || !address.endsWith(":")) return false;
  const slug = address.slice(legacyPrefix.length, -1);
  return legacySlugPattern.test(slug) && !coreReservedWorkspaceKeys.has(slug);
}

/** Read only own data properties. Inherited values, getters, hidden fields and
 * symbol keys are not part of the declarative legacy-storage contract. */
function dataRecord(value: unknown, owner: string, key?: string): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)
    || (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) {
    throw new ConfigurationError("configuration_declaration_invalid", owner, key);
  }
  const entries: [string, unknown][] = [];
  for (const name of Reflect.ownKeys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, name);
    if (typeof name !== "string" || !descriptor?.enumerable || !Object.hasOwn(descriptor, "value")) {
      throw new ConfigurationError("configuration_declaration_invalid", owner, key);
    }
    entries.push([name, descriptor.value]);
  }
  return Object.fromEntries(entries);
}

function legacyStorage(owner: string, declared: unknown, settings: readonly ConfigurationSetting[]): ReadonlyMap<string, ConfigurationStorage> {
  const result = new Map<string, ConfigurationStorage>();
  if (declared === undefined) return result;
  for (const [key, value] of Object.entries(dataRecord(declared, owner))) {
    const setting = settings.find(setting => setting.key === key);
    if (!setting) throw new ConfigurationError("configuration_declaration_invalid", owner, key);
    const mapping = dataRecord(value, owner, key), entries = Object.entries(mapping);
    if (!entries.length) throw new ConfigurationError("configuration_declaration_invalid", owner, key);
    for (const [scope, address] of entries) {
      const check = scope === "application" ? isAllowedLegacyApplication : scope === "resourcePrefix" ? isAllowedLegacyResourcePrefix : undefined;
      const supported = scope === "application" ? setting.scopes.includes("application") : scope === "resourcePrefix" && setting.scopes.includes("resource");
      if (!check || !supported || (address !== undefined && (typeof address !== "string" || !check(address)))) {
        throw new ConfigurationError("configuration_declaration_invalid", owner, key);
      }
    }
    const application = Object.hasOwn(mapping, "application") ? mapping.application as string | undefined : undefined;
    const resourcePrefix = Object.hasOwn(mapping, "resourcePrefix") ? mapping.resourcePrefix as string | undefined : undefined;
    if (application === undefined && resourcePrefix === undefined) throw new ConfigurationError("configuration_declaration_invalid", owner, key);
    result.set(key, {...(application === undefined ? {} : {application}), ...(resourcePrefix === undefined ? {} : {resourcePrefix})});
  }
  return result;
}

/** App assigns new addresses and supplies the Storage handle. Legacy declarations
 * can reuse only the finite historical addresses above. Core rejects overlapping
 * claims among this activation's registrations; neither check proves ownership
 * of unclaimed addresses in the earlier shared namespace. */
export function bindRuntimePluginConfigurations(storage: Storage, plugins: readonly LoadedRuntimePlugin[]): ReadonlyMap<string, PluginConfiguration> {
  const registrations: ConfigurationRegistration[] = [];
  for (const plugin of plugins) {
    const declaration = plugin.module.configuration;
    if (declaration === undefined) continue;
    const owner = plugin.manifest.id;
    // The imported module is JavaScript. Guard the fields needed to derive App
    // mappings, then leave schema/value/scope validation to the existing owner.
    if (!declaration || typeof declaration !== "object" || Array.isArray(declaration) || !Array.isArray(declaration.settings)) {
      throw new ConfigurationError("configuration_declaration_invalid", owner);
    }
    if (declaration.owner !== owner) throw new ConfigurationError("configuration_owner_mismatch", owner);
    for (const setting of declaration.settings) {
      if (!setting || typeof setting !== "object" || Array.isArray(setting) || typeof setting.key !== "string" || !Array.isArray(setting.scopes)) {
        throw new ConfigurationError("configuration_declaration_invalid", owner);
      }
    }
    const descriptor = Object.getOwnPropertyDescriptor(declaration, "legacyStorage");
    if (("legacyStorage" in declaration && !descriptor) || (descriptor && (!descriptor.enumerable || !Object.hasOwn(descriptor, "value")))) {
      throw new ConfigurationError("configuration_declaration_invalid", owner);
    }
    const legacy = legacyStorage(owner, descriptor?.value, declaration.settings);
    registrations.push({owner, declaration, storage: Object.fromEntries(declaration.settings.map(setting => {
      const prefix = `research-assistant:runtime-plugin.v1:${owner}:${setting.key}`, mapping = legacy.get(setting.key);
      return [setting.key, {
        ...(setting.scopes.includes("application") ? {application: mapping?.application ?? prefix} : {}),
        ...(setting.scopes.includes("resource") ? {resourcePrefix: mapping?.resourcePrefix ?? prefix + ":resource:"} : {}),
      }];
    }))});
  }
  return createPluginConfigurations(storage, registrations);
}
