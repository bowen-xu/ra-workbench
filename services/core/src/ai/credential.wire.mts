/** One-time generated Serde boundary from apps/desktop/src-tauri/src/core/ai/credential.rs at c54f79601cc6bd5fb778b939535a4ef95dd32d70. */
import type {JsonValue} from "@research-assistant/workbench-backend-sdk/json-wire";
import type {SerdeResult, Serde, Shape} from "@research-assistant/workbench-backend-sdk/serde";
import {defineSerde} from "@research-assistant/workbench-backend-sdk/serde";

export interface CredentialSummary {
  readonly "providerId": string;
  readonly "configured": boolean;
  readonly "maskedValue": (string | null);
}

export const CredentialSummarySerde = defineSerde<CredentialSummary>({kind:'struct',denyUnknown:false,fields:{
  "providerId": {shape: {kind: 'string'}},
  "configured": {shape: {kind: 'bool'}},
  "maskedValue": {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true}
}});

export interface ProviderCredential {
  readonly "apiKey": string;
  readonly "extensions": Readonly<Record<string, JsonValue>>;
}

export const ProviderCredentialSerde = defineSerde<ProviderCredential>({kind:'struct',denyUnknown:false,fields:{
  "apiKey": {shape: {kind: 'string'}},
  "extensions": {shape: {kind: 'map', item: {kind: 'json'}}}
}});

export interface CredentialDocument {
  readonly "schemaVersion": number;
  readonly "providers": Readonly<Record<string, ProviderCredential>>;
  readonly "mcp": Readonly<Record<string, ProviderCredential>>;
  readonly "extensions": Readonly<Record<string, JsonValue>>;
}

export const CredentialDocumentSerde = defineSerde<CredentialDocument>({kind:'struct',denyUnknown:false,fields:{
  "schemaVersion": {shape: {kind: 'u32'}},
  "providers": {shape: {kind: 'map', item: {kind: 'ref', resolve: () => ProviderCredentialSerde.shape}}},
  "mcp": {shape: {kind: 'map', item: {kind: 'ref', resolve: () => ProviderCredentialSerde.shape}}, default: 0},
  "extensions": {shape: {kind: 'map', item: {kind: 'json'}}}
}});

export interface LegacyProviderCredential {
  readonly "api-key": (string | null);
}

export const LegacyProviderCredentialSerde = defineSerde<LegacyProviderCredential>({kind:'struct',denyUnknown:false,fields:{
  "api-key": {shape: {kind: 'option', item: {kind: 'string'}}, aliases: ["api_key"]}
}});

export interface LegacyCredentialDocument {
  readonly "DeepSeek": (LegacyProviderCredential | null);
  readonly "QWen": (LegacyProviderCredential | null);
}

export const LegacyCredentialDocumentSerde = defineSerde<LegacyCredentialDocument>({kind:'struct',denyUnknown:false,fields:{
  "DeepSeek": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => LegacyProviderCredentialSerde.shape}}},
  "QWen": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => LegacyProviderCredentialSerde.shape}}}
}});
