// Original steering catalog/grant freeze, original ordered persisted injections and shared turn budget.
import { realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { SteeringError, validateSteeringInput, type SteeringInput } from '@research-assistant/agent-core/steering';
import { SkillInstructionsSerde, type SkillInstructions } from '@research-assistant/agent-core/skills/instructions';
import { MentionTargetSerde, type MentionTarget } from '@research-assistant/agent-core/user-input';
import type { SubmissionRecord } from '@research-assistant/agent-core/submission';
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { encodeCanonicalJsonValue, encodeJsonValue, decodeJsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import type { AppStore } from '../../storage/index.mts';
import type { Connection } from '../../storage/connection.mts';
import { SqlRepositoryError } from '../repository.mts';
import { workspaceEnvironmentResourceId } from '../workspace-scope.mts';
import { isTrusted, confirmed as confirmedTrust, TrustError } from '../repository/instruction-trust.mts';
import type { ConfirmedWorkspace } from '../repository/execution-workspaces.mts';
import { read as readSubmission } from '../repository/submissions.mts';
import { readSql as readApprovalSql } from '../repository/mcp-approvals.mts';
import { freezeGrantSql } from '../host-execution.mts';
import { readFromRoot } from '../mcp-config.mts';
import { InstructionReadError } from '../instructions.mts';
import { freeze } from './application.mts';
import { loadPrompts, validateMentions } from './injection.mts';
import { sameIdentity } from './resources.mts';

const PromptList = defineSerde<SkillInstructions[]>({ kind: 'array', item: SkillInstructionsSerde.shape });
const Grants = defineSerde<MentionTarget[]>({ kind: 'array', item: MentionTargetSerde.shape });
const Uuid = defineSerde<string>({ kind: 'uuid' });

export async function freezeGrants(db: Connection, store: AppStore, record: SubmissionRecord) {
  try {
    return await freezeGrantsSql(db, store, record);
  } catch (cause) {
    if (cause instanceof SqlRepositoryError) {
      throw cause.domainOr(new SteeringError('Unavailable'));
    }
    throw new SteeringError('Unavailable');
  }
}

export async function freezeGrantsSql(db: Connection, store: AppStore, record: SubmissionRecord) {
  let row;
  try {
    row = await db.get('select exists(select 1 from agent_turn_resource_grants where turn_id=?1)', record.turn_id);
  } catch (cause) {
    throw SqlRepositoryError.sql(cause);
  }
  if (row !== undefined && Object.values(row)[0] !== 0 && Object.values(row)[0] !== 0n) {
    return;
  }
  try {
    await freezeGrantSql(db, record);
  } catch (cause) {
    throw SqlRepositoryError.sql(cause);
  }
  let servers;
  try {
    servers = await readFromRoot(store.agentConfigurationDirectory()) ?? [];
  } catch {
    throw SqlRepositoryError.domain(new SteeringError('Unavailable'));
  }
  const grants: MentionTarget[] = [];
  for (const server of servers.filter(server => server.enabled)) {
    let receipt;
    try {
      receipt = await readApprovalSql(db, server.serverId);
    } catch (cause) {
      if (cause instanceof SqlRepositoryError && cause.kind === 'Sql')
        throw cause;
      throw SqlRepositoryError.domain(new SteeringError('Unavailable'));
    }
    if (receipt && receipt.environment_id === server.environmentId && receipt.revision === server.revision) {
      grants.push({
        kind: 'tool',
        serverId: server.serverId,
        environmentId: server.environmentId,
        revision: server.revision,
      });
    }
  }
  let json: string;
  try {
    json = new TextDecoder().decode(Grants.encode(grants));
  } catch {
    throw SqlRepositoryError.domain(new SteeringError('Invalid'));
  }
  try {
    await db.run('insert or ignore into agent_turn_resource_grants(turn_id,grants_json) values(?1,?2)', record.turn_id, json);
  } catch (cause) {
    throw SqlRepositoryError.sql(cause);
  }
}

export async function prepare(db: Connection, store: AppStore, input: SteeringInput, confirmed: ReadonlyMap<string, ConfirmedWorkspace>): Promise<SteeringInput> {
  if (input.user_input.length === 0)
    return input;
  const skillInstructions = [...input.skill_instructions];
  let request: string;
  try {
    const row = await db.get('select request_id from agent_submissions where conversation_id=?1 and turn_id=?2', input.scope.conversation_id, input.scope.turn_id);
    if (row === undefined || typeof Object.values(row)[0] !== 'string') {
      throw new Error('missing request');
    }
    request = Object.values(row)[0] as string;
  } catch {
    throw new SteeringError('Closed');
  }
  try {
    request = Uuid.decode(encodeJsonValue(request));
  } catch {
    throw new SteeringError('Invalid');
  }
  let record;
  try {
    record = await readSubmission(db, input.scope.conversation_id, request);
  } catch {
    throw new SteeringError('Unavailable');
  }
  if (!record)
    throw new SteeringError('Closed');
  try {
    await validateMentions(store, db, input.user_input, record.input.context);
  } catch {
    throw new SteeringError('Conflict');
  }
  let grants: MentionTarget[] = [];
  try {
    const row = await db.get('select grants_json from agent_turn_resource_grants where turn_id=?1', input.scope.turn_id);
    if (row) {
      const raw = Object.values(row)[0];
      if (typeof raw !== 'string')
        throw new Error('invalid grants');
      grants = Grants.decode(Buffer.from(raw));
    }
  } catch {
    throw new SteeringError('Invalid');
  }
  for (const reference of input.user_input) {
    if (reference.type === 'mention' && reference.target.kind === 'tool' && !grants.some(grant => Buffer.from(encodeCanonicalJsonValue({ ...grant })).equals(Buffer.from(encodeCanonicalJsonValue({ ...reference.target }))))) {
      continue;
    }
    if (reference.type !== 'skill')
      continue;
    const skill = record.input.skills.find(skill => sameIdentity(skill.descriptor.identity, reference.identity) && skill.descriptor.name === reference.name);
    if (!skill)
      continue;
    const selected = { ...skill, explicit: true };
    if (skillInstructions.some(prompt => sameIdentity(prompt.identity, reference.identity))) {
      continue;
    }
    let prompts: SkillInstructions[];
    try {
      if (reference.identity.environment_id === 'application') {
        const catalog = await freeze(store.agentConfigurationDirectory(), '');
        if (!catalog.some(current => sameIdentity(current.descriptor.identity, reference.identity) && current.descriptor.name === reference.name)) {
          continue;
        }
        const root = await realpath(store.agentConfigurationDirectory());
        prompts = await loadPrompts(root, [selected], opened => {
          if (opened.canonicalPath !== root)
            throw new InstructionReadError('Unauthorized');
        });
      } else {
        let resource: string;
        try {
          resource = Uuid.decode(encodeJsonValue(workspaceEnvironmentResourceId(reference.identity.environment_id) ?? ''));
        } catch {
          throw new SteeringError('Conflict');
        }
        const scope = confirmed.get(resource);
        if (scope === undefined)
          throw new SteeringError('Conflict');
        const root = await realpath(join(store.workspaceResourceDirectory(), resource, 'source'));
        prompts = await loadPrompts(root, [selected], async (opened) => {
          if (!await isTrusted(db, resource, opened, scope)) {
            throw new InstructionReadError('Unauthorized');
          }
        });
      }
    } catch (cause) {
      if (cause instanceof SteeringError)
        throw cause;
      throw new SteeringError('Conflict');
    }
    skillInstructions.push(...prompts);
  }
  const seen = new Set<string>();
  let bytes = 0n;
  const add = (prompts: readonly SkillInstructions[]) => {
    for (const prompt of prompts) {
      const key = new TextDecoder().decode(encodeCanonicalJsonValue({ ...prompt.identity }));
      if (seen.has(key))
        continue;
      seen.add(key);
      bytes += BigInt(Buffer.byteLength(prompt.contents));
      if (bytes > 1048576n || seen.size > 256)
        throw new SteeringError('Capacity');
    }
  };
  add(record.input.skillInstructions);
  let rows;
  try {
    rows = await db.all('select r.skill_instructions_json from agent_steering_resources r join agent_steering_inputs i on i.input_id=r.input_id where i.turn_id=?1 order by i.ordinal', input.scope.turn_id);
  } catch {
    throw new SteeringError('Unavailable');
  }
  for (const row of rows) {
    let prompts: SkillInstructions[];
    try {
      const raw = Object.values(row)[0];
      if (typeof raw !== 'string')
        throw new Error('invalid prompts');
      prompts = PromptList.decode(Buffer.from(raw));
    } catch {
      throw new SteeringError('Invalid');
    }
    add(prompts);
  }
  add(skillInstructions);
  const prepared = { ...input, skill_instructions: skillInstructions };
  validateSteeringInput(prepared);
  return prepared;
}
/** The resources whose skills a steering input names, each confirmed by the package that provides its kind before Core takes its connection for the steering's own transaction; that transaction then reads trust alone. A resource the package does not confirm is left out, so a skill of it that is in the record refuses the steering as an inactive resource's did, while a reference that is not in the record is skipped as before. Nothing is queued when the package cannot answer. */
export async function confirmSkillResources(store: AppStore, input: Pick<SteeringInput, 'user_input'>): Promise<ReadonlyMap<string, ConfirmedWorkspace>> {
  const scopes = new Map<string, ConfirmedWorkspace>();
  for (const reference of input.user_input) {
    const environment = reference.type === 'skill' ? reference.identity.environment_id : '';
    const rawId = typeof environment === 'string' ? workspaceEnvironmentResourceId(environment) : null;
    if (rawId === null)
      continue;
    let resource: string;
    try {
      resource = Uuid.decode(encodeJsonValue(rawId));
    } catch {
      continue;
    }
    if (scopes.has(resource))
      continue;
    let scope: ConfirmedWorkspace;
    try {
      scope = await confirmedTrust(store, resource);
    } catch (cause) {
      if (cause instanceof TrustError && cause.code === 'Inactive')
        continue;
      throw new SteeringError('Unavailable');
    }
    scopes.set(resource, scope);
  }
  return scopes;
}
