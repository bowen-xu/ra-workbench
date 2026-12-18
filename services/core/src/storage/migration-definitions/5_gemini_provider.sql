-- Migration 5: Register built-in Gemini API provider across LLM configuration and legacy AI run FK tables.

CREATE TABLE "ai_provider_settings_new" (
    provider_id text primary key check(provider_id in (
        'fixture-generation', 'deepseek', 'qwen-embedding', 'openai', 'openai_api', 'qwen', 'gemini'
    )),
    provider_kind text not null check(provider_kind in ('generation', 'embedding')),
    enabled integer not null default 0 check(enabled in (0, 1)),
    base_url text not null default '',
    region text not null default '',
    model_id text not null default '',
    thinking_mode text not null default 'disabled'
        check(thinking_mode in ('disabled', 'enabled')),
    timeout_ms integer not null default 60000 check(timeout_ms between 1000 and 300000),
    updated_at text not null
);

INSERT INTO "ai_provider_settings_new" (
    provider_id, provider_kind, enabled, base_url, region, model_id, thinking_mode, timeout_ms, updated_at
)
SELECT
    provider_id, provider_kind, enabled, base_url, region, model_id, thinking_mode, timeout_ms, updated_at
FROM "ai_provider_settings";

DROP TABLE "ai_provider_settings";
ALTER TABLE "ai_provider_settings_new" RENAME TO "ai_provider_settings";

INSERT OR IGNORE INTO "ai_provider_settings" (
    "provider_id", "provider_kind", "enabled", "base_url", "region", "model_id", "thinking_mode", "timeout_ms", "updated_at"
) VALUES (
    'gemini', 'generation', 0, 'https://generativelanguage.googleapis.com/v1beta/openai', '', '', 'disabled', 120000, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
);

INSERT OR IGNORE INTO "llm_provider_configs" (
    "provider_id", "enabled", "base_url", "timeout_ms", "updated_at"
) VALUES (
    'gemini', 0, '', 120000, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
);
