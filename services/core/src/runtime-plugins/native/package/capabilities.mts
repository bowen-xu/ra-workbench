// Original core/runtime_plugins/native/package/capabilities.rs, Workbench c54f796.
import type {Capability} from '../package.wire.mts';
function unique(actual: readonly Capability[]): boolean {return new Set(actual.map(value => value.id)).size === actual.length;}
export function capabilitiesMatch(actual: readonly Capability[], expected: readonly string[], allowAdditional = false): boolean {
  return (allowAdditional ? actual.length >= expected.length : actual.length === expected.length)
    && actual.every(value => value.version === 1)
    && expected.every(id => actual.some(value => value.id === id))
    && unique(actual);
}
