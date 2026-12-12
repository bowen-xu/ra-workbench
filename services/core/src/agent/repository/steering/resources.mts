// Original steering/resources.rs, c54f796: admission-time resources survive source changes.
import { parse as parseUuid, stringify as stringifyUuid } from '../../../runtime/uuid.mts';
import { SteeringError, type SteeringInput, type SteeringScope } from '@research-assistant/agent-core/steering';
import type { UserInput } from '@research-assistant/agent-api';
import { UserInputSerde } from '@research-assistant/workbench-backend-sdk/agent-shapes';
import { defineSerde } from '@research-assistant/workbench-backend-sdk/serde';
import { instructions } from '@research-assistant/agent-core/skills';
import type { Connection } from '../../../storage/connection.mts';

const userSerde = defineSerde<readonly UserInput[]>({ kind: 'array', item: UserInputSerde.shape });
const skillSerde = defineSerde<SteeringInput['skill_instructions']>({ kind: 'array', item: instructions.SkillInstructionsSerde.shape });

export async function read(db: Connection, id: string): Promise<readonly [readonly UserInput[], SteeringInput['skill_instructions']]> {
  let row;
  try {
    row = await db.get('select input_json,skill_instructions_json from agent_steering_resources where input_id=?1', [id]);
  } catch {
    throw new SteeringError('Unavailable');
  }
  if (row === undefined)
    return [[], []];
  try {
    return [
      userSerde.decode(Buffer.from(String(row.input_json))),
      skillSerde.decode(Buffer.from(String(row.skill_instructions_json))),
    ];
  } catch {
    throw new SteeringError('Invalid');
  }
}

export async function insert(db: Connection, input: SteeringInput): Promise<void> {
  if (input.user_input.length === 0)
    return;
  let user, skills;
  try {
    user = new TextDecoder().decode(userSerde.encode(input.user_input));
    skills = new TextDecoder().decode(skillSerde.encode(input.skill_instructions));
  } catch {
    throw new SteeringError('Invalid');
  }
  try {
    await db.run('insert into agent_steering_resources(input_id,input_json,skill_instructions_json) values(?1,?2,?3)', [input.input_id, user, skills]);
  } catch {
    throw new SteeringError('Unavailable');
  }
}

export async function input(db: Connection, scope: SteeringScope, id: string, text: string): Promise<SteeringInput> {
  let input_id;
  try {
    input_id = stringifyUuid(parseUuid(id));
  } catch {
    throw new SteeringError('Invalid');
  }
  const [user_input, skill_instructions] = await read(db, input_id);
  return {
    scope,
    input_id,
    text,
    user_input,
    skill_instructions,
  };
}
