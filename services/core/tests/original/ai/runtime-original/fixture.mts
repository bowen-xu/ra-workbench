import {type MutableDto, copyDto} from '../../serde-value.mts';
/** Original ai/tests.rs directory, database, draft and saved-settings helpers. */
import {mkdir, rm} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {JsonCredentialStore} from '../../../../src/ai/credential.mts';
import type {AiTaskSpecDraft, AiProviderSettings, AiProviderSettingsDraft} from '../../../../src/ai/model.mts';
export {database, preview} from './candidate-fixture.mts';
export class TestDirectory implements AsyncDisposable {
  private constructor(readonly path: string) {}
  static async new(): Promise<TestDirectory> {const path = join(tmpdir(), `research-assistant-ai-${randomUUID()}`); await mkdir(path); return new TestDirectory(path);}
  credentials(): JsonCredentialStore {return JsonCredentialStore.fromPath(join(this.path, 'credentials.json'));}
  async [Symbol.asyncDispose](): Promise<void> {await rm(this.path, {recursive: true, force: true});}
}
export function diagnosticDraft(providerId: string): MutableDto<AiTaskSpecDraft> {return copyDto<AiTaskSpecDraft>({taskKind: 'provider_diagnostic', providerId, modelSelection: null, userGoal: '',
  pipelineVersion: 'diagnostic-v1', promptVersion: 'diagnostic-v1', outputSchemaVersion: 1n, maxInputTokens: 128n, maxOutputTokens: 64n, timeoutMs: 5000n,
  scopeItems: [], overviewFields: [], overviewProfileSelectionRevision: null, paperTemplateRef: null, suggestionCandidateKind: null, matrixSynthesisContext: null,
  baseCandidateId: null, baseCandidateRevision: null, confirmedScopeHash: null, cloudConsentVersion: null});}
export function savedDraft(settings: AiProviderSettings): AiProviderSettingsDraft {return {providerId: settings.providerId, enabled: settings.enabled, baseUrl: settings.baseUrl,
  region: settings.region, modelId: settings.modelId, thinkingMode: settings.thinkingMode, timeoutMs: settings.timeoutMs};}
export function deepseekDraft(): AiProviderSettingsDraft {return {providerId: 'deepseek', enabled: true, baseUrl: 'https://api.deepseek.com', region: '', modelId: 'deepseek-v4-flash', thinkingMode: 'disabled', timeoutMs: 60000n};}
