// Original core/runtime_plugins/native/package.rs, Workbench c54f796.
import * as sdk from '@research-assistant/workbench-backend-sdk';
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {RuntimePluginCatalog, RuntimePluginPackage} from '../index.mts';
import {NativeHostError} from './diagnostics.mts';
import {NativeProfile} from './profile.mts';
import {PackageManifestSerde, type PackageManifest, type Manifest, type CombinedManifest, type NativeEntry, type CoreRequirement} from './package.wire.mts';
import {capabilitiesMatch, literatureMatches} from './package/capabilities.mts';
import {validate as validateWritingCombined} from './package/writing-combined.mts';
import {stageBytes} from './package/staging.mts';
import type {StagingSession, TemporaryDirectory} from './staging.mts';
export interface StagedHost {readonly directory: TemporaryDirectory; readonly executable: string; inputDirectory: TemporaryDirectory | null; readonly profile: NativeProfile; readonly session: StagingSession; readonly nodeScript?: boolean}
const LITERATURE_REQUIRED = ['core.workbench', 'core.workbench.source-workspace-host', 'core.sdk.literature-shared', 'core.notes', 'core.editor', 'core.hbs', 'core.agent', 'core.agent.tools', 'core.resources', 'core.pdf', 'core.models', 'core.docling', 'core.platform'];
const LITERATURE_OPTIONAL = ['core.agent.skills', 'core.agent.mcp'];
// These published Core contracts add no Native role or process authority.
const SUPPORTED_CORE_ADDITIONS = ['core.notes.guarded-page-actions', 'core.plugin-background-work', 'core.plugin-file-results', 'core.plugin-model-transforms', 'core.plugin-transport.exact-json'];
export function stage(catalog: RuntimePluginCatalog, key: string): Promise<StagedHost> {return stageFor(catalog, key, NativeProfile.Preview);}
export async function accept(catalog: RuntimePluginCatalog, key: string, profile: NativeProfile): Promise<RuntimePluginPackage> {
  let package_: RuntimePluginPackage;
  try {package_ = await catalog.package(key);} catch (cause) {
    if (typeof cause === 'object' && cause !== null && 'code' in cause && 'message' in cause && typeof cause.code === 'string' && typeof cause.message === 'string') {
      throw NativeHostError.forProfile(profile, ['runtime_plugin_package_unknown', 'runtime_plugin_package_key_invalid'].includes(cause.code) ? 'plugin_host_package_unavailable' : cause.code,
        ['runtime_plugin_package_unknown', 'runtime_plugin_package_key_invalid'].includes(cause.code) ? '显式选择的原生插件包不可用。' : cause.message).package(key);
    }
    throw cause;
  }
  let manifest: PackageManifest; try {manifest = PackageManifestSerde.decode(encodeJsonValue(package_.manifest));} catch {throw profileError(profile).package(key);}
  try {validatePackage(manifest, profile);} catch (cause) {if (cause instanceof NativeHostError) throw cause.package(key); throw cause;}
  return package_;
}
export async function stageFor(catalog: RuntimePluginCatalog, key: string, profile: NativeProfile): Promise<StagedHost> {
  async function resource(relative: string): Promise<Uint8Array> {
    try {return (await catalog.resource(key, relative)).bytes;} catch (cause) {
      if (typeof cause === 'object' && cause !== null && 'code' in cause && 'message' in cause && typeof cause.code === 'string' && typeof cause.message === 'string') throw NativeHostError.forProfile(profile, cause.code, cause.message).package(key);
      throw cause;
    }
  }
  const bytes = await resource('manifest.json'); let manifest: PackageManifest;
  try {manifest = PackageManifestSerde.decode(bytes);} catch {throw profileError(profile);}
  const native = validatePackage(manifest, profile); return stageBytes(catalog, await resource(native.entry), profile);
}
export function versionValid(version: string): boolean {return /^[0-9]+\.[0-9]+\.[0-9]+(?:-[A-Za-z0-9.-]+)?$/u.test(version);}
function validatePackage(manifest: PackageManifest, profile: NativeProfile): NativeEntry {
  if (manifest.nativeRole !== null && manifest.nativeRole !== profile) throw profileError(profile);
  if ('entry' in manifest) {
    if (profile === NativeProfile.SourceTrace) validateCombined(manifest);
    else if (profile === NativeProfile.ProjectFiles) validateWritingCombined(manifest); else throw profileError(profile);
  } else validate(manifest, profile);
  return manifest.native;
}
function validate(manifest: Manifest, profile: NativeProfile): void {
  const empty = (value: Manifest['dependencies']): boolean => value.required.length === 0 && value.optional.length === 0;
  // A package declares exactly the capability set its role accepts.
  const capabilities = profile === NativeProfile.SourceTrace ? literatureMatches(manifest.provides, false)
    : capabilitiesMatch(manifest.provides, profile === NativeProfile.ProjectFiles ? [NativeProfile.capability(profile), sdk.protocol.CAPABILITY_ID] : [NativeProfile.capability(profile)]);
  if (manifest.formatVersion !== 2 || manifest.apiVersion !== 1 || !versionValid(manifest.version)
    || !empty(manifest.dependencies) || !empty(manifest.consumes) || !capabilities) throw profileError(profile);
  validateNative(manifest.native, profile);
}
function validateCombined(manifest: CombinedManifest): void {
  const profile = NativeProfile.SourceTrace, withConfirmation = [...LITERATURE_REQUIRED, 'core.platform.confirmation'], withDiagnostics = [...withConfirmation, 'core.structured-resources.write-diagnostics'];
  const additional = manifest.consumes.required.filter(requirement => SUPPORTED_CORE_ADDITIONS.includes(requirement.id)).map(requirement => requirement.id);
  const requirements = [LITERATURE_REQUIRED, withConfirmation, withDiagnostics].some(expected => coreRequirementsMatch(manifest.consumes.required, [...expected, ...additional]));
  const optional = manifest.consumes.optional.filter(requirement => SUPPORTED_CORE_ADDITIONS.includes(requirement.id)).map(requirement => requirement.id);
  const allRequirements = [...manifest.consumes.required, ...manifest.consumes.optional];
  const uniqueRequirements = new Set(allRequirements.map(requirement => requirement.id)).size === allRequirements.length;
  const versionOk = (manifest.formatVersion === 2 && manifest.backend === null && manifest.data === null) || manifest.formatVersion === 3;
  if (!versionOk || manifest.apiVersion !== 1 || !versionValid(manifest.version)
    || manifest.dependencies.required.length !== 0 || manifest.dependencies.optional.length !== 0 || !literatureMatches(manifest.provides, true, manifest.formatVersion === 3) || !requirements
    || !coreRequirementsMatch(manifest.consumes.optional, [...LITERATURE_OPTIONAL, ...optional]) || !uniqueRequirements || manifest.entry !== 'entry.js' || manifest.styles.length !== 1 || manifest.styles[0] !== 'style.css'
    || manifest.uiRuntime === '' || manifest.uiRuntime.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '') !== manifest.uiRuntime) throw profileError(profile);
  validateNative(manifest.native, profile);
}
export function hasCapability(package_: RuntimePluginPackage, id: string, version: number | bigint | null): boolean {
  const manifest = package_.manifest, provides = manifest !== null && typeof manifest === 'object' && !Array.isArray(manifest) && 'provides' in manifest ? manifest.provides : undefined;
  return Array.isArray(provides) && provides.some(value => value !== null && typeof value === 'object' && !Array.isArray(value) && value.id === id
    && (version === null || typeof value.version === 'bigint' && value.version === BigInt(version)));
}
/** Older Native packages did not carry an operation inventory. They remain
 * compatible; a package that declares one opts into Core's generic admission
 * check without exposing its role-specific operation names to Core. */
export function hasNativeOperation(package_: RuntimePluginPackage, operation: string): boolean {
  const manifest = package_.manifest;
  if (manifest === null || typeof manifest !== 'object' || Array.isArray(manifest)
    || !('native' in manifest) || manifest.native === null || typeof manifest.native !== 'object'
    || Array.isArray(manifest.native)) return false;
  const operations = 'operations' in manifest.native ? manifest.native.operations : undefined;
  return operations === undefined || Array.isArray(operations) && operations.some(value => value === operation);
}
async function requireCapability(catalog: RuntimePluginCatalog, key: string, base: (catalog: RuntimePluginCatalog, key: string) => Promise<RuntimePluginPackage>, id: string, message: string): Promise<RuntimePluginPackage> {
  const package_ = await base(catalog, key); if (!hasCapability(package_, id, null)) throw NativeHostError.forProfile(NativeProfile.SourceTrace, 'plugin_host_capability_unavailable', message).package(key); return package_;
}
const literaturePackage = (catalog: RuntimePluginCatalog, key: string) => accept(catalog, key, NativeProfile.SourceTrace);
export async function acceptCatalog(catalog: RuntimePluginCatalog, key: string): Promise<RuntimePluginPackage> {return requireCapability(catalog, key, literaturePackage, sdk.catalog.CAPABILITY_ID, '所选文献包未声明完整题录读取方法。');}
export async function acceptCatalogSave(catalog: RuntimePluginCatalog, key: string): Promise<RuntimePluginPackage> {return requireCapability(catalog, key, acceptCatalog, sdk.catalog_save.CAPABILITY_ID, '所选文献包未声明题录保存方法。');}
export async function acceptNalQueries(catalog: RuntimePluginCatalog, key: string): Promise<RuntimePluginPackage> {return requireCapability(catalog, key, literaturePackage, sdk.nal_query.CAPABILITY_ID, '所选文献包未声明查询集合读取／保存方法。');}
export async function acceptNalBootstrap(catalog: RuntimePluginCatalog, key: string): Promise<RuntimePluginPackage> {return requireCapability(catalog, key, literaturePackage, sdk.nal_bootstrap.CAPABILITY_ID, '所选文献包未声明关系网络启动／读取方法。');}
export async function acceptNalAnnotation(catalog: RuntimePluginCatalog, key: string): Promise<RuntimePluginPackage> {return requireCapability(catalog, key, literaturePackage, sdk.nal_annotation_prepare.CAPABILITY_ID, '所选文献包未声明单份批注笔记方法。');}
export async function acceptNalMutation(catalog: RuntimePluginCatalog, key: string): Promise<RuntimePluginPackage> {return requireCapability(catalog, key, literaturePackage, sdk.nal_mutation.CAPABILITY_ID, '所选文献包未声明关系网络修改方法。');}
export function coreRequirementsMatch(actual: readonly CoreRequirement[], expected: readonly string[]): boolean {
  return actual.length === expected.length && actual.every(requirement => requirement.version === 1 && requirement.provider === 'core' && expected.includes(requirement.id))
    && new Set(actual.map(requirement => requirement.id)).size === expected.length;
}
export function validateNative(native: NativeEntry, profile: NativeProfile): void {
  if (native.role !== null && native.role !== profile) throw NativeHostError.forProfile(profile, 'plugin_host_profile_unsupported', '原生插件声明的角色与所选执行角色不匹配。');
  if (native.protocolVersion !== NativeProfile.protocolVersion(profile)) throw NativeHostError.forProfile(profile, 'plugin_host_protocol_incompatible', '原生插件协议版本不兼容。');
  const os = process.platform === 'darwin' ? 'macos' : process.platform, arch = process.arch === 'arm64' ? 'aarch64' : process.arch === 'x64' ? 'x86_64' : process.arch;
  if (process.platform === 'win32' || native.os !== os || native.arch !== arch) throw NativeHostError.forProfile(profile, 'plugin_host_platform_unsupported', '原生插件包与当前操作系统／架构不兼容。');
  const operations = native.operations ?? undefined;
  if (operations !== undefined && (new Set(operations).size !== operations.length
    || operations.some(operation => !/^[a-z][a-z0-9_]{0,63}$/u.test(operation)))) {
    throw NativeHostError.forProfile(profile, 'plugin_host_profile_unsupported', '原生插件操作声明无效。');
  }
}
export function profileError(profile: NativeProfile): NativeHostError {
  return NativeHostError.forProfile(profile, 'plugin_host_profile_unsupported', profile === NativeProfile.Preview ? '原生试点包必须只提供 writing.import-preview v1，且无其他依赖或入口。'
    : profile === NativeProfile.ProjectFiles ? '写作工程入口仅支持 writing.project-files v1 的已知独立包或组合包，且无额外执行权限。'
    : '文献原生入口仅支持 literature.note-trace-decision v1 的独立包或已知组合包，且无额外执行权限。');
}

export {acceptAnalysisHistory} from './package/analysis-history.mts';
export {acceptAnalysisWorkflow} from './package/analysis-workflow.mts';
export {acceptAttachments, acceptPdfImport} from './package/attachments.mts';
export {acceptBrowserCapture} from './package/browser-capture.mts';
export {acceptConcepts} from './package/concepts.mts';
export {acceptContextMetadata} from './package/context-metadata.mts';
export {acceptDerivedViews} from './package/derived-views.mts';
export {acceptDoi} from './package/doi.mts';
export {acceptDuplicateMerge} from './package/duplicate-merge.mts';
export {acceptDuplicateReview} from './package/duplicate-review.mts';
export {acceptDuplicateUndo} from './package/duplicate-undo.mts';
export {acceptEvidenceMatrix} from './package/evidence-matrix.mts';
export {acceptEvidenceRead} from './package/evidence-read.mts';
export {acceptEvidenceWrite} from './package/evidence-write.mts';
export {acceptLiteratureLifecycle} from './package/literature-lifecycle.mts';
export {acceptMetadata} from './package/metadata.mts';
export {acceptPaperConfirmation} from './package/paper-confirmation.mts';
export {acceptReadingEvidence, acceptHbsValidation, acceptUnreviewedSelection, acceptEditableTemplate, acceptPaperContext, acceptPaperContextPreview, acceptPaperContextPrepare, acceptPaperRetrievalTrace, acceptConceptRetrieval, acceptSemanticIndex} from './package/reading-evidence.mts';
export {acceptReadingHistory} from './package/reading-history.mts';
export {acceptReadingUnits} from './package/reading-units.mts';
export {acceptReferenceRecords} from './package/reference-records.mts';
export {acceptTrashCleanup} from './package/trash-cleanup.mts';
export {acceptImportJobs, acceptBibtex} from './package/import-jobs.mts';
