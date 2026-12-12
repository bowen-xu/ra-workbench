// Original core/ai/codex_model_catalog/commands.rs, Workbench c54f796.
import type { AgentModelResolver } from '../../agent/model.mts';
import { AiCommandError } from '../error.mts';

export async function getCodexCatalogVersions(models: AgentModelResolver, refresh: boolean | null) {
  try {
    return await models.codexCatalogVersions(refresh ?? false);
  } catch (cause) {
    throw AiCommandError.from(cause);
  }
}

export async function selectCodexCatalogVersion(models: AgentModelResolver, version: string) {
  try {
    return await models.selectCodexCatalogVersion(version);
  } catch (cause) {
    throw AiCommandError.from(cause);
  }
}
