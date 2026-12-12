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
];

/** Retained alias for compatibility with existing test imports. */
export const LEGACY_MIGRATIONS: readonly Migration[] = MIGRATIONS;

export const MIGRATIONS_WITH_FOREIGN_KEYS_DISABLED = MIGRATIONS.filter(value => value.foreignKeysDisabled).map(value => value.version);
