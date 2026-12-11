// Port of steering.rs, Workbench c54f796. Host authorization precedes same-turn admission.
import type { UserInput } from './user-input.mts';
import { validate as validateUserInput } from './user-input.mts';
import type { SkillInstructions } from './skills/instructions.mts';
import { sameSkillIdentity } from './skills.mts';
import type { TaskKind } from './protocol/index.mts';
import { isNilUuid, rustTrim, utf8Length } from './primitives.mts';

export interface SteeringScope {
  readonly conversation_id: string;
  readonly turn_id: string;
}

export interface SteeringInput {
  readonly scope: SteeringScope;
  readonly input_id: string;
  readonly text: string;
  readonly user_input: readonly UserInput[];
  readonly skill_instructions: readonly SkillInstructions[];
}
const MESSAGES = {
  Invalid: 'invalid steering input',
  Conflict: 'steering identity conflicts with saved input',
  ExpectedTurnMismatch: 'active turn differs from expected turn',
  NotSteerable: 'active task does not accept steering',
  Closed: 'turn no longer accepts input',
  Capacity: 'turn input capacity reached',
  Unavailable: 'steering storage unavailable',
} as const;

export class SteeringError extends Error {
  readonly actualTurnId: string | undefined;
  readonly taskKind: TaskKind | undefined;
  constructor(readonly code: keyof typeof MESSAGES, detail?: {
    actualTurnId: string;
  } | {
    taskKind: TaskKind;
  }) {
    super(MESSAGES[code]);
    this.name = 'SteeringError';
    this.actualTurnId = detail !== undefined && 'actualTurnId' in detail ? detail.actualTurnId : undefined;
    this.taskKind = detail !== undefined && 'taskKind' in detail ? detail.taskKind : undefined;
  }
}

export function validateSteeringInput(input: SteeringInput): void {
  const invalid = (): never => {
    throw new SteeringError('Invalid');
  };
  if (isNilUuid(input.scope.conversation_id) || isNilUuid(input.scope.turn_id) || isNilUuid(input.input_id)
    || rustTrim(input.text) === '' || utf8Length(input.text) > 65536n) {
    invalid();
  }
  try {
    validateUserInput(input.user_input, input.text);
  } catch {
    invalid();
  }
  let bytes = 0n;
  const seen: SkillInstructions['identity'][] = [];
  for (const prompt of input.skill_instructions) {
    bytes += utf8Length(prompt.contents);
    if (bytes > (1n << 64n) - 1n)
      throw new SteeringError('Capacity');
    if (bytes > 1048576n || rustTrim(prompt.contents) === '' || prompt.contents.includes('\0')
      || seen.some(id => sameSkillIdentity(id, prompt.identity)) || !input.user_input.some(item => item.type === 'skill' && item.name === prompt.name && sameSkillIdentity(item.identity, prompt.identity))) {
      invalid();
    }
    seen.push(prompt.identity);
  }
}
export type SteeringFuture<T> = Promise<T>;

export interface SteeringStore {
  enqueue(input: SteeringInput): Promise<void>;
  pending(scope: SteeringScope, finishIfEmpty: boolean): Promise<SteeringInput[]>;
  sealForStop(scope: SteeringScope): Promise<void>;
}

export interface SteeringRecoveryStore {
  recoverable(scope: SteeringScope): Promise<SteeringInput[]>;
}
