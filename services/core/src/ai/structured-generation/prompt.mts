// Original core/ai/structured_generation/prompt.rs, Workbench c54f796.
import type {SubmissionInput} from '@research-assistant/agent-core/submission';
import type {SkillDescriptor} from '@research-assistant/agent-core/skills';
import type {TextElement, UserInput} from '@research-assistant/agent-core/user-input';
export function bindSkill(input: SubmissionInput, skill: SkillDescriptor): SubmissionInput {
  const prefix = `按照 @${skill.name} 执行本次任务。\n\n`, offset = BigInt(prefix.length), itemIndex = BigInt(Math.max(input.userInput.length, 1));
  const elements: TextElement[] = [{startUtf16: BigInt('按照 '.length), endUtf16: BigInt('按照 '.length + 1 + skill.name.length), itemIndex}];
  const first = input.userInput[0];
  if (first?.type === 'text') elements.push(...first.textElements.map(value => ({...value, startUtf16: value.startUtf16 + offset, endUtf16: value.endUtf16 + offset})));
  const text = prefix + input.text;
  const userInput: UserInput[] = [{type: 'text', text, textElements: elements}, ...input.userInput.slice(1),
    {type: 'skill', name: skill.name, identity: skill.identity}];
  return {...input, text, userInput};
}
