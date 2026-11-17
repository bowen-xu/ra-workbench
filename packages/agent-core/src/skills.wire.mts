/** One-time generated Serde boundary from packages/agent-core/src/skills.rs at c54f79601cc6bd5fb778b939535a4ef95dd32d70. */
import type {JsonValue} from "@research-assistant/workbench-backend-sdk/json-wire";
import type {SerdeResult, Serde, Shape} from "@research-assistant/workbench-backend-sdk/serde";
import {defineSerde} from "@research-assistant/workbench-backend-sdk/serde";
import type {SkillIdentity} from '@research-assistant/agent-api';
import {SkillIdentitySerde} from '@research-assistant/workbench-backend-sdk/agent-shapes';

export interface SubmissionSkill {
  readonly "descriptor": SkillDescriptor;
  readonly "explicit": boolean;
}

export const SubmissionSkillSerde = defineSerde<SubmissionSkill>({kind:'struct',denyUnknown:true,fields:{
  "descriptor": {shape: {kind: 'ref', resolve: () => SkillDescriptorSerde.shape}},
  "explicit": {shape: {kind: 'bool'}}
}});

export interface SkillDescriptor {
  readonly "identity": SkillIdentity;
  readonly "name": string;
  readonly "description": string;
  readonly "allow_implicit_invocation": boolean;
}

export const SkillDescriptorSerde = defineSerde<SkillDescriptor>({kind:'struct',denyUnknown:true,fields:{
  "identity": {shape: {kind: 'ref', resolve: () => SkillIdentitySerde.shape}},
  "name": {shape: {kind: 'string'}},
  "description": {shape: {kind: 'string'}},
  "allow_implicit_invocation": {shape: {kind: 'bool'}}
}});

export interface CatalogEntry {
  readonly "skill": SkillDescriptor;
  readonly "description_truncated": boolean;
}

export const CatalogEntrySerde = defineSerde<CatalogEntry>({kind:'struct',denyUnknown:true,fields:{
  "skill": {shape: {kind: 'ref', resolve: () => SkillDescriptorSerde.shape}},
  "description_truncated": {shape: {kind: 'bool'}}
}});
