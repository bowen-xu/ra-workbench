// Original frozen catalog tool registration. Model arguments cannot add roots or claim explicit selection.
import { isAbsolute } from 'node:path';
import { ToolExecutor, RunError, type ToolNameResolution } from '@research-assistant/agent-core/runner';
import type { ToolCall, ToolDefinition } from '@research-assistant/agent-core/model';
import { renderCatalog, renderSubmissionCatalog, SkillError, type SkillDescriptor, type SkillIdentity } from '@research-assistant/agent-core/skills';
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { encodeCanonicalJsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import type { AppStore } from '../../storage/index.mts';
import { InstructionReadError, type InstructionAuthorization } from '../instructions.mts';
import { decodeObject } from '../tool-arguments.mts';
import { SkillReadError, loadSelected } from './files.mts';
import { loadResource, sameIdentity, validateResourceRequest, type ResourceRequest } from './resources.mts';
import { relative } from './packages.mts';

const READ = 'research_load_skill';
const RESOURCE = 'research_read_skill_resource';
const HINT = 'Provide the exact skill identity and declared resource fields with their required types.';

export interface RegisteredSkill {
  descriptor: SkillDescriptor;
  root: string;
  explicit: boolean;
  authorize: InstructionAuthorization;
}
const identityShape = {
  kind: 'struct',
  denyUnknown: true,
  fields: Object.fromEntries(['environment_id', 'source_id', 'revision'].map(key => [key, { shape: { kind: 'string' as const } }])),
} as const;
const LoadArgsSerde = defineSerde<{
  identity: SkillIdentity;
}>({
  kind: 'struct',
  denyUnknown: true,
  fields: { identity: { shape: identityShape } },
});
const ResourceRequestSerde = defineSerde<ResourceRequest>({
  kind: 'struct',
  denyUnknown: true,
  fields: {
    identity: { shape: identityShape },
    path: { shape: { kind: 'string' } },
    expected_revision: { shape: { kind: 'option', item: { kind: 'string' } } },
  },
});

export class SkillTools extends ToolExecutor {
  private selectedInTurn: ((identity: SkillIdentity) => Promise<boolean>) | null = null;
  constructor(private readonly skills: readonly RegisteredSkill[], private readonly maxBodyBytes: bigint) {
    super();
    if (maxBodyBytes === 0n || maxBodyBytes > 1024n * 1024n)
      throw new SkillError('Budget');
    renderCatalog(skills.map(skill => skill.descriptor), 2n);
    if (skills.some(skill => !isAbsolute(skill.root)))
      throw new SkillError('Invalid');
  }
  withTurnSelections(store: AppStore, turn: string) {
    this.selectedInTurn = async (identity) => {
      let db;
      try {
        db = await store.sharedAgentConnection().lock();
        const row = await db.raw.get("select exists(select 1 from agent_steering_resources r join agent_steering_inputs i on i.input_id=r.input_id, json_each(r.input_json) j where i.turn_id=?1 and json_extract(j.value,'$.type')='skill' and json_extract(j.value,'$.identity.environment_id')=?2 and json_extract(j.value,'$.identity.source_id')=?3 and json_extract(j.value,'$.identity.revision')=?4)", [turn, identity.environment_id, identity.source_id, identity.revision]);
        return row !== undefined && Object.values(row)[0] !== 0 && Object.values(row)[0] !== 0n;
      } catch {
        return false;
      } finally {
        await db?.close();
      }
    };
    return this;
  }
  catalog(maxBytes: bigint) {
    return renderSubmissionCatalog(this.skills.map(skill => ({ descriptor: skill.descriptor, explicit: skill.explicit })), maxBytes);
  }
  definitions(): ToolDefinition[] {
    if (this.skills.length === 0 || this.selectedInTurn === null && !this.skills.some(skill => skill.explicit || skill.descriptor.allow_implicit_invocation)) {
      return [];
    }
    const identity = {
      type: 'object',
      properties: {
        environment_id: { type: 'string' },
        source_id: { type: 'string' },
        revision: { type: 'string' },
      },
      required: ['environment_id', 'source_id', 'revision'],
      additionalProperties: false,
    };
    return [
      {
        namespace: null,
        name: READ,
        description: 'Load the full instructions for a skill from the supplied catalog using its exact identity and revision. This grants no additional tool or resource permissions.',
        parameters: {
          type: 'object',
          properties: { identity },
          required: ['identity'],
          additionalProperties: false,
        },
      },
      {
        namespace: null,
        name: RESOURCE,
        description: "Read a UTF-8 reference or script as text within a catalog skill's package. Load SKILL.md first and follow its resource references. Paths are relative to its directory; no execution, external paths, or links. Returns the resource's own revision; use expected_revision to require that version on reread (null for first read). Resources are read on demand, not frozen at submission.",
        parameters: {
          type: 'object',
          properties: {
            identity,
            path: { type: 'string' },
            expected_revision: { type: ['string', 'null'] },
          },
          required: ['identity', 'path', 'expected_revision'],
          additionalProperties: false,
        },
      },
    ];
  }
  private async selected(call: ToolCall) {
    if (this.definitions().length === 0) {
      throw new RunError('ToolRejected');
    }
    let identity: SkillIdentity;
    let resource: ResourceRequest | null = null;
    if (call.name === READ) {
      identity = decodeObject(call.arguments, HINT, LoadArgsSerde).identity;
    } else if (call.name === RESOURCE) {
      resource = decodeObject(call.arguments, HINT, ResourceRequestSerde);
      try {
        validateResourceRequest(resource);
      } catch {
        throw new RunError(
          'ToolArguments',
          'path must be a relative UTF-8 file path inside the skill package without leading "/", "..", or control characters.',
        );
      }
      identity = resource.identity;
    } else {
      throw new RunError('ToolNotFound');
    }
    let registered: RegisteredSkill | undefined;
    let sameSourceSkill: RegisteredSkill | undefined;
    for (const skill of this.skills) {
      const available =
        skill.explicit
        || skill.descriptor.allow_implicit_invocation
        || await this.selectedInTurn?.(skill.descriptor.identity) === true;
      if (sameIdentity(skill.descriptor.identity, identity) && (available || await this.selectedInTurn?.(identity) === true)) {
        registered = skill;
        break;
      }
      if (
        available
        && skill.descriptor.identity.environment_id === identity.environment_id
        && skill.descriptor.identity.source_id === identity.source_id
      ) {
        sameSourceSkill = skill;
      }
    }
    if (!registered) {
      if (sameSourceSkill) {
        const expected = sameSourceSkill.descriptor.identity;
        throw new RunError(
          'ToolArguments',
          `Skill revision did not match the current turn catalog; pass exact identity {"environment_id":"${expected.environment_id}","source_id":"${expected.source_id}","revision":"${expected.revision}"}.`,
        );
      }
      throw new RunError(
        'ToolArguments',
        'Requested skill identity is not in the current turn catalog; copy exact environment_id, source_id, and revision from the active turn skill catalog.',
      );
    }
    return [
      {
        ...registered,
        descriptor: structuredClone(registered.descriptor),
        explicit: registered.explicit || await this.selectedInTurn?.(identity) === true,
      },
      resource,
    ] as const;
  }
  override requiresResultReceipt(call: ToolCall) {
    return call.name !== READ && call.name !== RESOURCE;
  }
  override resolveName(name: string): ToolNameResolution {
    return name === READ || name === RESOURCE ? 'registered' : 'notFound';
  }
  async validate(call: ToolCall) {
    await this.selected(call);
  }
  async authorizeAndExecute(call: ToolCall) {
    const [selected, resource] = await this.selected(call);
    try {
      const loaded = resource ? {
        resource: await (async () => {
          const loaded = await loadResource(selected.root, selected.descriptor, selected.explicit, resource, this.maxBodyBytes, selected.authorize);
          return { ...loaded, identity: { ...loaded.identity } };
        })(),
      } : {
        skill: await (async () => {
          const loaded = await loadSelected(selected.root, selected.descriptor, selected.explicit, this.maxBodyBytes, selected.authorize);
          return {
            identity: { ...loaded.identity },
            name: selected.descriptor.name,
            body: loaded.body,
            executionDirectory: relative(loaded.identity),
          };
        })(),
      };
      return {
        content: new TextDecoder().decode(encodeCanonicalJsonValue(loaded)),
        is_error: false,
      };
    } catch (cause) {
      const error = SkillReadError.from(cause);
      const code = error.kind === 'NotFound' ? 'not_found' : error.kind === 'Selection' && error.original instanceof SkillError && error.original.code === 'Stale' ? 'stale' : error.kind === 'Read' && error.original instanceof InstructionReadError && error.original.kind === 'Unauthorized' ? 'unauthorized' : error.kind === 'Read' && error.original instanceof InstructionReadError && error.original.kind === 'Budget' || error.kind === 'Selection' && error.original instanceof SkillError && error.original.code === 'Budget' ? 'budget_exceeded' : 'unavailable';
      return {
        content: new TextDecoder().decode(encodeCanonicalJsonValue({
          error: code,
          message: 'Skill or resource was not loaded. Do not assume its contents are available.',
        })),
        is_error: true,
      };
    }
  }
}
