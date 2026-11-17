/** One-time generated Serde boundary from packages/agent-core/src/config.rs at c54f79601cc6bd5fb778b939535a4ef95dd32d70. */
import type {JsonValue} from "@research-assistant/workbench-backend-sdk/json-wire";
import type {SerdeResult, Serde, Shape} from "@research-assistant/workbench-backend-sdk/serde";
import {defineSerde} from "@research-assistant/workbench-backend-sdk/serde";

export const DEFAULT_INSTRUCTION_BYTES = 32 * 1024;

export const MAX_INSTRUCTION_BYTES = 1024 * 1024;

export type ConfigTier =
  "application"
  | "user"
  | "workspace"
  | "directory"
  | "session"
  | "turn";

export const ConfigTierSerde = defineSerde<ConfigTier>({kind:'enum',variants:[
{name:"application",shape:{kind:'unit'},unit:true},
{name:"user",shape:{kind:'unit'},unit:true},
{name:"workspace",shape:{kind:'unit'},unit:true},
{name:"directory",shape:{kind:'unit'},unit:true},
{name:"session",shape:{kind:'unit'},unit:true},
{name:"turn",shape:{kind:'unit'},unit:true}
]});

export interface ConfigOrigin {
  readonly "tier": ConfigTier;
  readonly "source_id": string;
  readonly "revision": string;
}

export const ConfigOriginSerde = defineSerde<ConfigOrigin>({kind:'struct',denyUnknown:true,fields:{
  "tier": {shape: {kind: 'ref', resolve: () => ConfigTierSerde.shape}},
  "source_id": {shape: {kind: 'string'}},
  "revision": {shape: {kind: 'string'}}
}});

export interface InstructionConfigPatch {
  readonly "max_bytes": (bigint | null);
  readonly "fallback_filenames": (readonly (string)[] | null);
}

export const InstructionConfigPatchSerde = defineSerde<InstructionConfigPatch>({kind:'struct',denyUnknown:true,fields:{
  "max_bytes": {shape: {kind: 'option', item: {kind: 'usize'}}},
  "fallback_filenames": {shape: {kind: 'option', item: {kind: 'array', item: {kind: 'string'}}}}
}});

export interface ConfigLayer {
  readonly "origin": ConfigOrigin;
  readonly "instructions": InstructionConfigPatch;
}

export const ConfigLayerSerde = defineSerde<ConfigLayer>({kind:'struct',denyUnknown:true,fields:{
  "origin": {shape: {kind: 'ref', resolve: () => ConfigOriginSerde.shape}},
  "instructions": {shape: {kind: 'ref', resolve: () => InstructionConfigPatchSerde.shape}}
}});

export interface InstructionConfigSnapshot {
  readonly "environment_id": string;
  readonly "layers": readonly (ConfigLayer)[];
}

export const InstructionConfigSnapshotSerde = defineSerde<InstructionConfigSnapshot>({kind:'struct',denyUnknown:true,fields:{
  "environment_id": {shape: {kind: 'string'}},
  "layers": {shape: {kind: 'array', item: {kind: 'ref', resolve: () => ConfigLayerSerde.shape}}}
}});

export interface ResolvedSetting<T> {
  readonly "value": T;
  readonly "origin": (ConfigOrigin | null);
}

export function ResolvedSettingSerde<T>(TShape: Shape): Serde<ResolvedSetting<T>> {
  return defineSerde<ResolvedSetting<T>>({kind:'struct',denyUnknown:true,fields:{
  "value": {shape: TShape},
  "origin": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => ConfigOriginSerde.shape}}}
}});
}

export interface ResolvedInstructionConfig {
  readonly "max_bytes": ResolvedSetting<bigint>;
  readonly "fallback_filenames": ResolvedSetting<readonly (string)[]>;
}

export const ResolvedInstructionConfigSerde = defineSerde<ResolvedInstructionConfig>({kind:'struct',denyUnknown:true,fields:{
  "max_bytes": {shape: {kind: 'ref', resolve: () => ResolvedSettingSerde({kind: 'usize'}).shape}},
  "fallback_filenames": {shape: {kind: 'ref', resolve: () => ResolvedSettingSerde({kind: 'array', item: {kind: 'string'}}).shape}}
}});
