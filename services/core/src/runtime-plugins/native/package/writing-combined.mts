import type {CombinedManifest} from '../package.wire.mts';
import {versionValid, validateNative, profileError} from '../package.mts';
import {NativeProfile} from '../profile.mts';
function unique(values: readonly string[]): boolean {return new Set(values).size === values.length;}
function dependenciesValid(values: readonly unknown[]): boolean {
  const ids = values.flatMap(value => value !== null && typeof value === 'object' && !Array.isArray(value) && 'id' in value && typeof value.id === 'string' ? [value.id] : []);
  return ids.length === values.length && unique(ids) && values.every(value => value !== null && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === 2 && 'id' in value && 'apiVersion' in value
    && typeof value.id === 'string' && value.id.length > 0 && value.apiVersion === 1n);
}
function capabilitiesValid(values: CombinedManifest['provides']): boolean {
  return values.length > 0 && unique(values.map(value => value.id)) && values.every(value => value.id.length > 0 && value.version === 1);
}
function requirementsValid(values: CombinedManifest['consumes']['required']): boolean {
  return unique(values.map(value => value.id)) && values.every(value => value.id.length > 0 && (value.provider === null || value.provider.length > 0) && value.version === 1);
}
export function validate(manifest: CombinedManifest): void {
  const profile = NativeProfile.ProjectFiles;
  const versionOk = (manifest.formatVersion === 2 && manifest.backend === null && manifest.data === null) || manifest.formatVersion === 3;
  if (!versionOk || manifest.apiVersion !== 1 || !versionValid(manifest.version)
    || !dependenciesValid(manifest.dependencies.required) || !dependenciesValid(manifest.dependencies.optional) || !capabilitiesValid(manifest.provides)
    || !requirementsValid(manifest.consumes.required) || !requirementsValid(manifest.consumes.optional) || manifest.entry !== 'entry.js' || manifest.styles.length !== 1 || manifest.styles[0] !== 'style.css'
    || manifest.uiRuntime === '' || manifest.uiRuntime.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '') !== manifest.uiRuntime) throw profileError(profile);
  validateNative(manifest.native, profile);
}
