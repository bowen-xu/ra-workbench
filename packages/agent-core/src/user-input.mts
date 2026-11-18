// Original Core user_input.rs forwards the same public immutable input owner.
export type {MentionTarget, TextElement, UserInput} from '@research-assistant/agent-api';
export {validateUserInput as validate} from '@research-assistant/agent-api';
export {UserInputSerde, MentionTargetSerde, TextElementSerde} from '@research-assistant/workbench-backend-sdk/agent-shapes';
export * as evidence from './user-input/evidence.mts';
