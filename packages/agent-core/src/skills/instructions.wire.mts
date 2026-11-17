/** One-time generated Serde boundary from packages/agent-core/src/skills/instructions.rs at c54f79601cc6bd5fb778b939535a4ef95dd32d70. */
import type {JsonValue} from "@research-assistant/workbench-backend-sdk/json-wire";
import type {SerdeResult, Serde, Shape} from "@research-assistant/workbench-backend-sdk/serde";
import {defineSerde} from "@research-assistant/workbench-backend-sdk/serde";
import type {SkillIdentity} from '@research-assistant/agent-api';
import {SkillIdentitySerde} from '@research-assistant/workbench-backend-sdk/agent-shapes';

export interface SkillInstructions {
  readonly "identity": SkillIdentity;
  readonly "name": string;
  readonly "contents": string;
}

export const SkillInstructionsSerde = defineSerde<SkillInstructions>({kind:'struct',denyUnknown:true,fields:{
  "identity": {shape: {kind: 'ref', resolve: () => SkillIdentitySerde.shape}},
  "name": {shape: {kind: 'string'}},
  "contents": {shape: {kind: 'string'}}
}});
