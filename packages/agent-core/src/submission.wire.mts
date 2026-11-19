/** One-time generated Serde boundary from packages/agent-core/src/submission.rs at c54f79601cc6bd5fb778b939535a4ef95dd32d70. */
import type {JsonValue} from "@research-assistant/workbench-backend-sdk/json-wire";
import type {SerdeResult, Serde, Shape} from "@research-assistant/workbench-backend-sdk/serde";
import {defineSerde} from "@research-assistant/workbench-backend-sdk/serde";
import type {UserInput, ContextText} from '@research-assistant/agent-api';
import {UserInputSerde, ContextTextSerde} from '@research-assistant/workbench-backend-sdk/agent-shapes';
import {type SkillInstructions, SkillInstructionsSerde} from "./skills/instructions.wire.mts";
import {type ModelIdentity, ModelIdentitySerde} from "./protocol/event.wire.mts";
import {type InstructionFragment, InstructionFragmentSerde} from "./instructions.wire.mts";
import {type InstructionConfigSnapshot, InstructionConfigSnapshotSerde} from "./config.wire.mts";
import {type SubmissionSkill, SubmissionSkillSerde} from "./skills.wire.mts";

export interface SubmissionInput {
  readonly "text": string;
  readonly "userInput": readonly (UserInput)[];
  readonly "skillInstructions": readonly (SkillInstructions)[];
  readonly "model": ModelIdentity;
  readonly "reasoningEffort": (string | null);
  readonly "serviceTier": (string | null);
  readonly "remoteCompactionV2": (boolean | null);
  readonly "context": readonly (ContextText)[];
  readonly "instructions": readonly (InstructionFragment)[];
  readonly "instructionConfigs": readonly (InstructionConfigSnapshot)[];
  readonly "skills": readonly (SubmissionSkill)[];
}

export const SubmissionInputSerde = defineSerde<SubmissionInput>({kind:'struct',denyUnknown:true,fields:{
  "text": {shape: {kind: 'string'}},
  "userInput": {shape: {kind: 'array', item: {kind: 'ref', resolve: () => UserInputSerde.shape}}, skipEmpty: true, default: []},
  "skillInstructions": {shape: {kind: 'array', item: {kind: 'ref', resolve: () => SkillInstructionsSerde.shape}}, skipEmpty: true, default: []},
  "model": {shape: {kind: 'ref', resolve: () => ModelIdentitySerde.shape}},
  "reasoningEffort": {shape: {kind: 'option', item: {kind: 'string'}}},
  "serviceTier": {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true, default: null},
  "remoteCompactionV2": {shape: {kind: 'option', item: {kind: 'bool'}}, skipNone: true, default: null},
  "context": {shape: {kind: 'array', item: {kind: 'ref', resolve: () => ContextTextSerde.shape}}},
  "instructions": {shape: {kind: 'array', item: {kind: 'ref', resolve: () => InstructionFragmentSerde.shape}}, skipEmpty: true, default: []},
  "instructionConfigs": {shape: {kind: 'array', item: {kind: 'ref', resolve: () => InstructionConfigSnapshotSerde.shape}}, skipEmpty: true, default: []},
  "skills": {shape: {kind: 'array', item: {kind: 'ref', resolve: () => SubmissionSkillSerde.shape}}, skipEmpty: true, default: []}
}});
