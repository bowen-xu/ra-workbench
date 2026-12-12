import { tomlJsonValue } from './config/toml-json.mts';
import { encodeJsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
// Original core/agent/compaction_hook_config.rs, c54f796. Codex e363b08c discovery/config_rules, Apache-2.0, Copyright 2025 OpenAI.
import path from 'node:path';
import { createHash } from 'node:crypto';
import { parse as parseToml } from 'smol-toml';
import { RRegex } from 'rregex';
import { defineSerde, readShape, type Shape } from '@research-assistant/workbench-backend-sdk/serde';
import { compaction_hooks as hooks } from '@research-assistant/agent-core/context';
import type { ModelIdentity } from '@research-assistant/agent-core/protocol';
import { isNilUuid, ownedValueEqual, utf8Length, compareRustStrings, rustTrim } from '@research-assistant/agent-core/primitives';
import type { ProcessSpec } from './process.mts';
import { ProcessCompactionHooks, HookCommandError, type CompactionHookCommandSource, type AuthorizedHookCommand } from './compaction-hook-process.mts';

export * as source from './compaction-hook-config/source.mts';
export * as consent from './compaction-hook-config/consent.mts';
export * as factory from './compaction-hook-config/factory.mts';
export * as native from './compaction-hook-config/native.mts';

export class HookConfigError extends Error {
  constructor() {
    super('invalid or unavailable hook configuration');
  }
}

export interface HookInvocationAuthority {
  check(id: string, revision: string, request: hooks.CompactionHookRequest): void;
}

export class ConfiguredHookStage {
  static readonly Stop = new ConfiguredHookStage('stop', null);
  static readonly SubagentStop = new ConfiguredHookStage('subagentStop', null);
  private constructor(readonly kind: 'compaction' | 'stop' | 'subagentStop', readonly stage: hooks.CompactionHookStage | null) { }
  static Compaction(stage: hooks.CompactionHookStage) {
    return new ConfiguredHookStage('compaction', stage);
  }
  compaction() {
    return this.stage;
  }
}

export class ConfiguredHook {
  constructor(readonly id: string, readonly stage: ConfiguredHookStage, readonly enabled: boolean, readonly matcher: string | null, readonly program: string, readonly directory: string | null, readonly arguments_: readonly string[], readonly environment: ReadonlyMap<string, string>, readonly timeout: bigint, readonly output_bytes: bigint) { }
  candidate(): ProcessSpec {
    if (this.directory === null)
      throw new HookConfigError();
    return this.spec(this.directory);
  }
  candidateIn(workspace: string): ProcessSpec {
    if (!path.isAbsolute(workspace) || path.normalize(workspace) !== workspace || workspace.split(path.sep).some(part => part === '.' || part === '..') || this.directory !== null && this.directory !== workspace) {
      throw new HookConfigError();
    }
    return this.spec(workspace);
  }
  spec(directory: string): ProcessSpec {
    return {
      program: this.program,
      arguments: [...this.arguments_],
      directory,
      environment: new Map(this.environment),
    };
  }
}
export type HookAuthorization = (handler: ConfiguredHook, revision: string) => AuthorizedHookCommand | Promise<AuthorizedHookCommand>;

export class HookConfiguration {
  constructor(readonly revisionValue: string, readonly handlersValue: readonly ConfiguredHook[]) { }
  revision() {
    return this.revisionValue;
  }
  handlers() {
    return this.handlersValue;
  }
  async authorize(model: ModelIdentity, grant: HookAuthorization, observer: hooks.HookHandlerObserver, authority: HookInvocationAuthority): Promise<hooks.ConcurrentCompactionHooks> {
    try {
      return new hooks.ConcurrentCompactionHooks(await this.authorizedHandlers(model, grant, authority), observer);
    } catch {
      throw new HookConfigError();
    }
  }
  async authorizedHandlers(model: ModelIdentity, authorize: HookAuthorization, live: HookInvocationAuthority): Promise<hooks.CompactionHookHandler[]> {
    if (rustTrim(model.providerId) === '' || rustTrim(model.modelId) === '') {
      throw new HookConfigError();
    }
    const out: hooks.CompactionHookHandler[] = [];
    for (const handler of this.handlersValue) {
      const stage = handler.stage.compaction();
      if (!handler.enabled || stage === null)
        continue;
      if (handler.matcher !== null)
        throw new HookConfigError();
      const plan = await authorize(handler, this.revisionValue);
      if (!path.isAbsolute(plan.process.program) || !path.isAbsolute(plan.process.directory)) {
        throw new HookConfigError();
      }
      let process;
      try {
        process = new ProcessCompactionHooks(new FrozenCommand(handler.id, this.revisionValue, live, structuredClone(model), stage, plan), handler.timeout, handler.output_bytes);
      } catch {
        throw new HookConfigError();
      }
      out.push({
        id: handler.id,
        stage,
        hooks: process,
      });
    }
    return out;
  }
}

export class FrozenCommand implements CompactionHookCommandSource {
  constructor(readonly handler_id: string, readonly revision: string, readonly authority: HookInvocationAuthority, readonly model: ModelIdentity, readonly stage: hooks.CompactionHookStage, readonly plan: AuthorizedHookCommand) { }
  prepare(request: hooks.CompactionHookRequest): AuthorizedHookCommand | null {
    if (!ownedValueEqual(request.model, this.model) || request.stage !== this.stage) {
      throw new HookCommandError();
    }
    try {
      this.authority.check(this.handler_id, this.revision, request);
    } catch {
      throw new HookCommandError();
    }
    return {
      process: {
        program: this.plan.process.program,
        arguments: [...this.plan.process.arguments],
        directory: this.plan.process.directory,
        environment: new Map(this.plan.process.environment),
      },
      transcript_path: this.plan.transcript_path,
      launcher: this.plan.launcher,
    };
  }
}

interface Handler {
  id: string;
  stage: string;
  enabled: boolean;
  matcher: string | null;
  program: string;
  directory: string | null;
  arguments: string[];
  environment: Record<string, string>;
  timeout_ms: bigint;
  max_output_bytes: bigint;
}
const handlerShape: Shape = {
  kind: 'struct',
  denyUnknown: true,
  fields: {
    id: { shape: { kind: 'string' } },
    stage: { shape: { kind: 'string' } },
    enabled: { shape: { kind: 'bool' }, default: false },
    matcher: { shape: { kind: 'option', item: { kind: 'string' } } },
    program: { shape: { kind: 'string' } },
    directory: { shape: { kind: 'option', item: { kind: 'string' } } },
    arguments: { shape: { kind: 'array', item: { kind: 'string' } }, default: [] },
    environment: { shape: { kind: 'map', item: { kind: 'string' } }, default: {} },
    timeout_ms: { shape: { kind: 'u64' } },
    max_output_bytes: { shape: { kind: 'usize' } },
  },
};
const documentShape: Shape = {
  kind: 'struct',
  denyUnknown: true,
  fields: {
    schema_version: { shape: { kind: 'u32' } },
    handlers: { shape: { kind: 'array', item: handlerShape }, default: [] },
  },
};
const DocumentSerde = defineSerde<{
  schema_version: number;
  handlers: Handler[];
}>(documentShape);

export function parse(text: string): HookConfiguration {
  try {
    if (utf8Length(text) > 256n * 1024n)
      throw new HookConfigError();
    const document = DocumentSerde.decode(encodeJsonValue(tomlJsonValue(parseToml(text, { integersAsBigInt: true }))));
    if (document.schema_version !== 1 || document.handlers.length > 32) {
      throw new HookConfigError();
    }
    const ids = new Set<string>();
    const handlers: ConfiguredHook[] = [];
    for (const handler of document.handlers) {
      const id = readShape({ kind: 'uuid' }, handler.id) as string;
      if (isNilUuid(id) || ids.has(id) || handler.arguments.length > 64 || Object.keys(handler.environment).length > 64 || handler.timeout_ms === 0n || handler.timeout_ms > 24n * 60n * 60n * 1000n || handler.max_output_bytes < 1n || handler.max_output_bytes > 1024n * 1024n) {
        throw new HookConfigError();
      }
      ids.add(id);
      const stage = handler.stage === 'pre_compact' ? ConfiguredHookStage.Compaction('preCompact') : handler.stage === 'post_compact' ? ConfiguredHookStage.Compaction('postCompact') : handler.stage === 'session_start_compact' ? ConfiguredHookStage.Compaction('sessionStartCompact') : handler.stage === 'stop' ? ConfiguredHookStage.Stop : handler.stage === 'subagent_stop' ? ConfiguredHookStage.SubagentStop : null;
      if (stage === null)
        throw new HookConfigError();
      if (stage !== ConfiguredHookStage.Stop && handler.matcher !== null && !matcherAll(handler.matcher) && !matcherExact(handler.matcher)) {
        try {
          const pattern = new RRegex(handler.matcher);
          pattern.free();
        } catch {
          process.stderr.write('Skipping hook with invalid matcher\n');
          continue;
        }
      }
      const valid = (value: string) => utf8Length(value) <= 4096n && !value.includes('\0');
      if (!valid(handler.program) || handler.directory !== null && !valid(handler.directory) || handler.arguments.some(value => !valid(value)) || Object.entries(handler.environment).some(([key, value]) => key === '' || key.includes('=') || !valid(key) || !valid(value)) || !path.isAbsolute(handler.program) || handler.directory !== null && !path.isAbsolute(handler.directory)) {
        throw new HookConfigError();
      }
      handlers.push(new ConfiguredHook(id, stage, handler.enabled, handler.matcher, handler.program, handler.directory, handler.arguments, new Map(Object.entries(handler.environment).sort(([a], [b]) => compareRustStrings(a, b))), handler.timeout_ms, handler.max_output_bytes));
    }
    return new HookConfiguration(createHash('sha256').update(text).digest('hex'), handlers);
  } catch {
    throw new HookConfigError();
  }
}
export const matcherAll = (matcher: string) => matcher === '' || matcher === '*';
export const matcherExact = (matcher: string) => /^[A-Za-z0-9_|]*$/u.test(matcher);

export function matchesHookMatcher(matcher: string | null, agentType: string): boolean {
  if (matcher === null || matcherAll(matcher))
    return true;
  if (matcherExact(matcher))
    return matcher.split('|').some(part => part === agentType);
  try {
    const pattern = new RRegex(matcher);
    try {
      return pattern.isMatch(agentType);
    } finally {
      pattern.free();
    }
  } catch {
    return false;
  }
}
