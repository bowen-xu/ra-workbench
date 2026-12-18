-- Migration 4: Decouple LLM provider transport protocol & auth mode overrides,
-- and add conversation-scoped permission grants for risky mutating plugin tools.

ALTER TABLE llm_provider_configs
  ADD COLUMN auth_mode text check(auth_mode is null or auth_mode in ('api-key', 'chatgpt-login'));

ALTER TABLE llm_provider_configs
  ADD COLUMN protocol text check(protocol is null or protocol in ('openai-compatible', 'openai-chat', 'openai-responses', 'codex-cli'));

CREATE TABLE agent_plugin_tool_grants (
  conversation_id text not null references agent_conversations(id) on delete cascade,
  tool_name text not null check(length(trim(tool_name)) > 0),
  granted_at text not null default (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  primary key (conversation_id, tool_name)
);
