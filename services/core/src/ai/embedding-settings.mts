// Original core/ai/embedding_settings.rs, Workbench c54f796.
import type { Connection } from '../storage/connection.mts';
import type { JsonCredentialStore } from './credential.mts';
import type { AiProviderSettings, AiProviderSettingsDraft } from './model.mts';
import { saveProviderSettings } from './settings-repository.mts';

export type { AiProviderSettings, AiProviderSettingsDraft } from './model.mts';

export interface ConfiguredEmbeddingSpace {
  readonly region: string;
  readonly modelId: string;
}

export async function configuredSpaceIn(db: Connection): Promise<ConfiguredEmbeddingSpace | null> {
  const row = await db.get(`select region, model_id from ai_provider_settings
             where provider_id = 'qwen-embedding' and enabled = 1
               and length(trim(model_id)) > 0`, []) as Record<string, unknown> | undefined;
  if (row === undefined)
    return null;
  if (typeof row.region !== 'string' || typeof row.model_id !== 'string') {
    throw new TypeError('Invalid column type');
  }
  return { region: row.region, modelId: row.model_id };
}

export function saveIn(db: Connection, credentials: JsonCredentialStore, draft: AiProviderSettingsDraft): Promise<AiProviderSettings> {
  return saveProviderSettings(db, credentials, draft);
}
