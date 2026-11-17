// Port of skills/instructions.rs, Codex e363b08c, Apache-2.0, Copyright 2025 OpenAI.
export type {SkillInstructions} from './instructions.wire.mts';
export {SkillInstructionsSerde} from './instructions.wire.mts';
import type {SkillInstructions} from './instructions.wire.mts';
export function renderSkillInstructions(value: SkillInstructions): string {
  return `<skill>\n<name>${value.name}</name>\n<source>${value.identity.source_id}</source>\n${value.contents}\n</skill>`;
}
