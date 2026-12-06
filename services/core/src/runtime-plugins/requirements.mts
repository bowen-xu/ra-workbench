// Structural reads of a package manifest. Core never decodes a manifest into
// the workbench's frontend type here; it only names what a package cannot
// start without, for installation and enablement decisions.
import {validId} from './management/store.mts';

/** A declared plugin dependency with its API version, or a required capability
 * that names the plugin providing it. Core capabilities and unnamed providers
 * are resolved by the workbench and are never installed. */
export type PluginRequirement =
  | {readonly kind: 'plugin'; readonly id: string; readonly apiVersion: number}
  | {readonly kind: 'capability'; readonly id: string; readonly version: number; readonly provider: string};

function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}
function list(value: unknown): readonly unknown[] {return Array.isArray(value) ? value : [];}
/** Package manifests decoded from their files carry integers as bigint; the
 * market index, read from JSON, carries numbers. Both name the same version. */
function version(value: unknown): number | undefined {
  const integer = typeof value === 'bigint' && value <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(value) : value;
  return typeof integer === 'number' && Number.isSafeInteger(integer) && integer > 0 ? integer : undefined;
}
function text(value: unknown): string | undefined {return typeof value === 'string' && value.length > 0 ? value : undefined;}

/** What a package cannot start without. An unusable declaration is left to
 * the workbench's manifest validation. */
export function requiredRequirements(manifest: unknown): readonly PluginRequirement[] {
  const value = object(manifest); if (!value) return [];
  const requirements: PluginRequirement[] = [];
  for (const item of list(object(value.dependencies)?.required)) {
    const entry = object(item), id = text(entry?.id), apiVersion = version(entry?.apiVersion);
    if (id !== undefined && validId(id) && apiVersion !== undefined) requirements.push({kind: 'plugin', id, apiVersion});
  }
  for (const item of list(object(value.consumes)?.required)) {
    const entry = object(item), provider = text(entry?.provider), id = text(entry?.id), capabilityVersion = version(entry?.version);
    if (id !== undefined && provider !== undefined && provider !== 'core' && validId(provider) && capabilityVersion !== undefined)
      requirements.push({kind: 'capability', id, version: capabilityVersion, provider});
  }
  return requirements;
}
/** Declared plugins the package uses when they are present. */
export function optionalPluginRequirements(manifest: unknown): readonly {readonly id: string; readonly apiVersion: number}[] {
  const value = object(manifest); if (!value) return [];
  const requirements: {id: string; apiVersion: number}[] = [];
  for (const item of list(object(value.dependencies)?.optional)) {
    const entry = object(item), id = text(entry?.id), apiVersion = version(entry?.apiVersion);
    if (id !== undefined && validId(id) && apiVersion !== undefined) requirements.push({id, apiVersion});
  }
  return requirements;
}
/** The plugin a requirement asks for. */
export function requirementTarget(requirement: PluginRequirement): string {
  return requirement.kind === 'plugin' ? requirement.id : requirement.provider;
}
/** Whether a package with that identity meets the requirement. */
export function satisfiesRequirement(manifest: unknown, requirement: PluginRequirement): boolean {
  if (requirement.kind === 'plugin') return version(object(manifest)?.apiVersion) === requirement.apiVersion;
  return list(object(manifest)?.provides).some(item => {
    const entry = object(item);
    return text(entry?.id) === requirement.id && version(entry?.version) === requirement.version;
  });
}
export function requirementLabel(requirement: PluginRequirement): string {
  return requirement.kind === 'plugin' ? `API ${requirement.apiVersion}` : `提供 ${requirement.id} · v${requirement.version}`;
}
