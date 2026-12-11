// Original execution/sampling_skills.rs: frozen successful loads only, never changed files or model prose.
import type { SkillIdentity } from '@research-assistant/agent-api';
import { SkillIdentitySerde } from '@research-assistant/workbench-backend-sdk/agent-shapes';
import { defineSerde, type Shape } from '@research-assistant/workbench-backend-sdk/serde';
import { encodeCanonicalJsonValue } from '@research-assistant/workbench-backend-sdk/json-wire';
import { ModelError, type ContentPart } from '@research-assistant/agent-core/model';
import { RunError } from '@research-assistant/agent-core/runner';
import type { ConversationProjection } from '@research-assistant/agent-core/protocol';
import type { SubmissionRecord, SubmissionStore } from '@research-assistant/agent-core/submission';
import { SkillInstructionsSerde, renderSkillInstructions, type SkillInstructions } from '@research-assistant/agent-core/skills/instructions';
import { relative } from '../skills/packages.mts';
import { frozenContents } from '../skills/injection.mts';

const string: Shape = { kind: 'string' };
const structure = (fields: Record<string, Shape>): Shape => ({
  kind: 'struct',
  denyUnknown: true,
  fields: Object.fromEntries(Object.entries(fields).map(([name, shape]) => [name, { shape }])),
});
const LoadedSerde = defineSerde<{
  skill: {
    identity: SkillIdentity;
    name: string;
    body: string;
    executionDirectory: string;
  };
}>(structure({
  skill: structure({
    identity: SkillIdentitySerde.shape,
    name: string,
    body: string,
    executionDirectory: string,
  }),
}));
const LoadArgsSerde = defineSerde<{
  identity: SkillIdentity;
}>(structure({ identity: SkillIdentitySerde.shape }));
const key = (identity: SkillIdentity): string => Buffer.from(SkillIdentitySerde.encode(identity)).toString();

export async function restore(submissions: SubmissionStore, record: SubmissionRecord, history: ConversationProjection): Promise<ContentPart[]> {
  const turn = history.turn(record.turn_id);
  if (!turn)
    throw new RunError('EventSink');
  const known = new Map(record.input.skillInstructions.map(prompt => [key(prompt.identity), prompt]));
  const extra: ContentPart[] = [];
  const insert = (prompt: SkillInstructions): void => {
    const previous = known.get(key(prompt.identity));
    if (previous) {
      if (Buffer.compare(Buffer.from(SkillInstructionsSerde.encode(previous)), Buffer.from(SkillInstructionsSerde.encode(prompt))) !== 0) {
        throw RunError.fromModel(new ModelError('InvalidStream'));
      }
    } else {
      extra.push({ kind: 'text', text: renderSkillInstructions(prompt) });
      known.set(key(prompt.identity), prompt);
    }
  };
  let inputs;
  try {
    inputs = await submissions.getHistorySteering(record.conversation_id, record.turn_id);
  } catch {
    throw new RunError('EventSink');
  }
  for (const input of inputs) {
    const item = turn.items.get(input.input_id);
    if (!item || !item.completed || item.kind.type !== 'userMessage' || item.text !== input.text) {
      continue;
    }
    for (const prompt of input.skill_instructions)
      insert(prompt);
  }
  for (const id of turn.itemOrder) {
    const result = turn.items.get(id);
    if (!result)
      throw new RunError('EventSink');
    const kind = result.kind;
    if (typeof kind !== 'object' || kind.type !== 'toolResult' || kind.isError !== false || !result.completed) {
      continue;
    }
    const call = [...turn.items.values()].find(item => item.completed && typeof item.kind === 'object' && item.kind.type === 'toolCall' && item.kind.callId === kind.callId && item.kind.name === 'research_load_skill');
    if (!call)
      continue;
    let args, loaded;
    try {
      args = LoadArgsSerde.decode(Buffer.from(call.text));
      loaded = LoadedSerde.decode(Buffer.from(result.text));
    } catch {
      throw RunError.fromModel(new ModelError('InvalidStream'));
    }
    const body = loaded.skill;
    const descriptor = record.input.skills.find(skill => key(skill.descriptor.identity) === key(args.identity));
    if (!descriptor || key(body.identity) !== key(args.identity) || body.name !== descriptor.descriptor.name || body.body === '' || Buffer.byteLength(body.body) > 1024 * 1024 || body.executionDirectory !== relative(body.identity)) {
      throw RunError.fromModel(new ModelError('InvalidStream'));
    }
    insert({
      identity: body.identity,
      name: body.name,
      contents: frozenContents(body.body, body.identity),
    });
  }
  return extra;
}
