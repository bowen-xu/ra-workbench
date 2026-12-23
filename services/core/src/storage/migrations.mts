import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';

export interface Migration {readonly version: number; readonly sql: string; readonly sha256: string; readonly foreignKeysDisabled: boolean;}

/** Baseline schema version starting from 0 (Research Assistant 0.8.0+). */
export const BASELINE_VERSION = 0;

/** Pre-reset 0.8.0 schema version eligible for one-time re-anchoring to version 0. */
export const PRE_RESET_080_VERSION = 251;

const baselineSql = await readFile(new URL('./migration-definitions/0_baseline.sql', import.meta.url), 'utf8');
const pluginSchemaVerificationStateSql = await readFile(
  new URL('./migration-definitions/1_plugin_schema_verification_state.sql', import.meta.url),
  'utf8',
);
const agentWebAccessSettingsSql = await readFile(
  new URL('./migration-definitions/2_agent_web_access_settings.sql', import.meta.url),
  'utf8',
);
const subagentOrchestrationSql = await readFile(
  new URL('./migration-definitions/3_subagent_orchestration.sql', import.meta.url),
  'utf8',
);
const llmTransportAndPluginToolGrantsSql = await readFile(
  new URL('./migration-definitions/4_llm_transport_and_plugin_tool_grants.sql', import.meta.url),
  'utf8',
);
const geminiProviderSql = await readFile(
  new URL('./migration-definitions/5_gemini_provider.sql', import.meta.url),
  'utf8',
);
const agentConversationGoalsSql = await readFile(
  new URL('./migration-definitions/6_agent_conversation_goals.sql', import.meta.url),
  'utf8',
);
const agentGoalBudgetAndPolicySql = await readFile(
  new URL('./migration-definitions/7_agent_goal_budget_and_policy.sql', import.meta.url),
  'utf8',
);
const agentGoalHistorySql = await readFile(
  new URL('./migration-definitions/8_agent_goal_history.sql', import.meta.url),
  'utf8',
);
const subagentContextRestrictionSql = await readFile(
  new URL('./migration-definitions/9_subagent_context_restriction.sql', import.meta.url),
  'utf8',
);
const userDictionarySql = await readFile(
  new URL('./migration-definitions/10_user_dictionary.sql', import.meta.url),
  'utf8',
);

export const MIGRATIONS: readonly Migration[] = [
  {
    version: BASELINE_VERSION,
    sql: baselineSql,
    sha256: createHash('sha256').update(baselineSql).digest('hex'),
    foreignKeysDisabled: true,
  },
  {
    version: 1,
    sql: pluginSchemaVerificationStateSql,
    sha256: createHash('sha256').update(pluginSchemaVerificationStateSql).digest('hex'),
    foreignKeysDisabled: false,
  },
  {
    version: 2,
    sql: agentWebAccessSettingsSql,
    sha256: createHash('sha256').update(agentWebAccessSettingsSql).digest('hex'),
    foreignKeysDisabled: false,
  },
  {
    version: 3,
    sql: subagentOrchestrationSql,
    sha256: createHash('sha256').update(subagentOrchestrationSql).digest('hex'),
    foreignKeysDisabled: false,
  },
  {
    version: 4,
    sql: llmTransportAndPluginToolGrantsSql,
    sha256: createHash('sha256').update(llmTransportAndPluginToolGrantsSql).digest('hex'),
    foreignKeysDisabled: false,
  },
  {
    version: 5,
    sql: geminiProviderSql,
    sha256: createHash('sha256').update(geminiProviderSql).digest('hex'),
    foreignKeysDisabled: true,
  },
  {
    version: 6,
    sql: agentConversationGoalsSql,
    sha256: createHash('sha256').update(agentConversationGoalsSql).digest('hex'),
    foreignKeysDisabled: false,
  },
  {
    version: 7,
    sql: agentGoalBudgetAndPolicySql,
    sha256: createHash('sha256').update(agentGoalBudgetAndPolicySql).digest('hex'),
    foreignKeysDisabled: true,
  },
  {
    version: 8,
    sql: agentGoalHistorySql,
    sha256: createHash('sha256').update(agentGoalHistorySql).digest('hex'),
    foreignKeysDisabled: false,
  },
  {
    version: 9,
    sql: subagentContextRestrictionSql,
    sha256: createHash('sha256').update(subagentContextRestrictionSql).digest('hex'),
    foreignKeysDisabled: false,
  },
  {
    version: 10,
    sql: userDictionarySql,
    sha256: createHash('sha256').update(userDictionarySql).digest('hex'),
    foreignKeysDisabled: false,
  },
];

/** Retained alias for compatibility with existing test imports. */
export const LEGACY_MIGRATIONS: readonly Migration[] = MIGRATIONS;

export const MIGRATIONS_WITH_FOREIGN_KEYS_DISABLED = MIGRATIONS.filter(value => value.foreignKeysDisabled).map(value => value.version);
