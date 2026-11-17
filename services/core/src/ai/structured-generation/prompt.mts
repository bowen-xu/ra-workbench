// Original core/ai/structured_generation/prompt.rs, Workbench c54f796.
import type {SubmissionInput} from '@research-assistant/agent-core/submission';
import type {SkillDescriptor} from '@research-assistant/agent-core/skills';
import type {TextElement, UserInput} from '@research-assistant/agent-core/user-input';
export function bindSkill(input: SubmissionInput, skill: SkillDescriptor): void {
  const prefix = `按照 @${skill.name} 执行本次任务。\n\n`, offset = prefix.length, itemIndex = Math.max(input.user_input.length, 1);
  const elements: TextElement[] = [{start_utf16: '按照 '.length, end_utf16: '按照 '.length + 1 + skill.name.length, item_index: itemIndex}]; const first = input.user_input[0];
  if (first && 'Text' in first) elements.push(...first.Text.text_elements.map(value => ({...value, start_utf16: value.start_utf16 + offset, end_utf16: value.end_utf16 + offset})));
  input.text = prefix + input.text; const text: UserInput = {Text: {text: input.text, text_elements: elements}}; if (input.user_input.length === 0) input.user_input.push(text); else input.user_input[0] = text; input.user_input.push({Skill: {name: skill.name, identity: skill.identity}});
}
