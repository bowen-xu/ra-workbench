// Original core/runtime_plugins/native/package/writing_combined.rs, Workbench c54f796.
import type {CombinedManifest} from '../package.wire.mts';
import {versionValid, coreRequirementsMatch, validateNative, profileError} from '../package.mts';
import {NativeProfile} from '../profile.mts';
import {capabilitiesMatch} from './capabilities.mts';
const REQUIRED = ['core.workbench', 'core.workbench.writing-frontend', 'core.workbench.writing-runtime', 'core.notes', 'core.editor', 'core.hbs',
  'core.agent', 'core.agent.tools', 'core.agent.writing-dispatch-admission', 'core.agent.writing-compaction-retirement', 'core.resources', 'core.pdf', 'core.models', 'core.git', 'core.platform'];
export function validate(manifest: CombinedManifest): void {
  const profile = NativeProfile.WritingProjects, optional = [['literature.citations', 'literature_library'], ['core.agent.skills', 'core'], ['core.agent.mcp', 'core']];
  const optionalValid = manifest.consumes.optional.length === optional.length && optional.every(([id, provider]) => manifest.consumes.optional.filter(actual => actual.id === id && actual.provider === provider && actual.version === 1).length === 1);
  const dependency = manifest.dependencies.optional[0], dependencyValid = manifest.dependencies.optional.length === 1 && dependency !== null && typeof dependency === 'object' && !Array.isArray(dependency)
    && Object.keys(dependency).length === 2 && 'id' in dependency && 'apiVersion' in dependency && dependency.id === 'literature_library' && dependency.apiVersion === 1n;
  if (manifest.formatVersion !== 2 || manifest.id !== NativeProfile.pluginId(profile) || manifest.apiVersion !== 1 || !versionValid(manifest.version)
    || manifest.dependencies.required.length !== 0 || !dependencyValid || !capabilitiesMatch(manifest.provides, ['writing.projects', 'writing.note-catalog', 'writing.project-files', 'writing.import-preview'], true)
    || !coreRequirementsMatch(manifest.consumes.required, REQUIRED) || !optionalValid || manifest.entry !== 'entry.js' || manifest.styles.length !== 1 || manifest.styles[0] !== 'style.css'
    || manifest.uiRuntime === '' || manifest.uiRuntime.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '') !== manifest.uiRuntime) throw profileError(profile);
  validateNative(manifest.native, profile);
}
