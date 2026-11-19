// Source-derived finite gate algorithms from apps/desktop/src-tauri/src/core/runtime_plugins/native/package/reading_evidence.rs, c54f796.
import * as sdk from '@research-assistant/workbench-backend-sdk';
import * as readingEvidence from '../../reading-evidence.mts';
import type {RuntimePluginCatalog, RuntimePluginPackage} from '../../index.mts';
import {NativeHostError} from '../diagnostics.mts';
import {NativeProfile} from '../profile.mts';
import {accept, hasCapability} from '../package.mts';
export async function acceptReadingEvidence(catalog: RuntimePluginCatalog, key: string): Promise<RuntimePluginPackage> {
  const package_ = await accept(catalog, key, NativeProfile.NoteTraceDecision);
  for (const id of [readingEvidence.CAPABILITY_ID]) if (!hasCapability(package_, id, 1)) throw NativeHostError.forProfile(NativeProfile.NoteTraceDecision, 'plugin_host_capability_unavailable', "所选文献包未声明显式冻结来源读取方法。").package(key);
  return package_;
}
export async function acceptHbsValidation(catalog: RuntimePluginCatalog, key: string): Promise<RuntimePluginPackage> {
  const package_ = await accept(catalog, key, NativeProfile.NoteTraceDecision);
  for (const id of [sdk.structured_validation.CAPABILITY_ID, readingEvidence.CAPABILITY_ID]) if (!hasCapability(package_, id, 1)) throw NativeHostError.forProfile(NativeProfile.NoteTraceDecision, 'plugin_host_capability_unavailable', "所选文献包未声明结构化校验或其冻结来源读取能力。").package(key);
  return package_;
}
export async function acceptUnreviewedSelection(catalog: RuntimePluginCatalog, key: string): Promise<RuntimePluginPackage> {
  const package_ = await accept(catalog, key, NativeProfile.NoteTraceDecision);
  for (const id of [sdk.review_selection.CAPABILITY_ID]) if (!hasCapability(package_, id, 1)) throw NativeHostError.forProfile(NativeProfile.NoteTraceDecision, 'plugin_host_capability_unavailable', "所选文献包未声明未校验范围的纯选择能力。").package(key);
  return package_;
}
export async function acceptEditableTemplate(catalog: RuntimePluginCatalog, key: string): Promise<RuntimePluginPackage> {
  const package_ = await accept(catalog, key, NativeProfile.NoteTraceDecision);
  for (const id of [sdk.editable_template.CAPABILITY_ID]) if (!hasCapability(package_, id, sdk.editable_template.CAPABILITY_VERSION)) throw NativeHostError.forProfile(NativeProfile.NoteTraceDecision, 'plugin_host_capability_unavailable', "所选文献包未声明可编辑阅读模板的纯校验能力。").package(key);
  return package_;
}
export async function acceptPaperContext(catalog: RuntimePluginCatalog, key: string): Promise<RuntimePluginPackage> {
  const package_ = await accept(catalog, key, NativeProfile.NoteTraceDecision);
  for (const id of [sdk.paper_context_wire.CAPABILITY_ID]) if (!hasCapability(package_, id, sdk.paper_context_wire.CAPABILITY_VERSION)) throw NativeHostError.forProfile(NativeProfile.NoteTraceDecision, 'plugin_host_capability_unavailable', "所选文献包未声明论文上下文的纯准备能力。").package(key);
  return package_;
}
export async function acceptPaperContextPreview(catalog: RuntimePluginCatalog, key: string): Promise<RuntimePluginPackage> {
  const package_ = await acceptPaperContext(catalog, key);
  for (const id of [sdk.paper_context_preview.CAPABILITY_ID]) if (!hasCapability(package_, id, sdk.paper_context_preview.CAPABILITY_VERSION)) throw NativeHostError.forProfile(NativeProfile.NoteTraceDecision, 'plugin_host_capability_unavailable', "所选文献包未声明论文上下文的有序预览能力。").package(key);
  return package_;
}
export async function acceptPaperContextPrepare(catalog: RuntimePluginCatalog, key: string): Promise<RuntimePluginPackage> {
  const package_ = await acceptPaperContext(catalog, key);
  for (const id of [sdk.paper_context_prepare.CAPABILITY_ID]) if (!hasCapability(package_, id, sdk.paper_context_prepare.CAPABILITY_VERSION)) throw NativeHostError.forProfile(NativeProfile.NoteTraceDecision, 'plugin_host_capability_unavailable', "所选文献包未声明阅读资料与截图的准备能力。").package(key);
  return package_;
}
export async function acceptPaperRetrievalTrace(catalog: RuntimePluginCatalog, key: string): Promise<RuntimePluginPackage> {
  const package_ = await accept(catalog, key, NativeProfile.NoteTraceDecision);
  for (const id of [sdk.paper_retrieval.CAPABILITY_ID]) if (!hasCapability(package_, id, sdk.paper_retrieval.CAPABILITY_VERSION)) throw NativeHostError.forProfile(NativeProfile.NoteTraceDecision, 'plugin_host_capability_unavailable', "所选文献包未声明论文范围检索预览的纯校验能力。").package(key);
  return package_;
}
export async function acceptConceptRetrieval(catalog: RuntimePluginCatalog, key: string): Promise<RuntimePluginPackage> {
  const package_ = await accept(catalog, key, NativeProfile.NoteTraceDecision);
  for (const id of [sdk.concept_retrieval.CAPABILITY_ID]) if (!hasCapability(package_, id, sdk.concept_retrieval.CAPABILITY_VERSION)) throw NativeHostError.forProfile(NativeProfile.NoteTraceDecision, 'plugin_host_capability_unavailable', "所选文献包未声明概念检索预览的有限规则。").package(key);
  return package_;
}
export async function acceptSemanticIndex(catalog: RuntimePluginCatalog, key: string): Promise<RuntimePluginPackage> {
  const package_ = await accept(catalog, key, NativeProfile.NoteTraceDecision);
  for (const id of [sdk.semantic_index.rules.CAPABILITY_ID]) if (!hasCapability(package_, id, sdk.semantic_index.rules.CAPABILITY_VERSION)) throw NativeHostError.forProfile(NativeProfile.NoteTraceDecision, 'plugin_host_capability_unavailable', "所选文献包未声明语义索引的有限规则。").package(key);
  return package_;
}
