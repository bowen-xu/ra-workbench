// Original context_configuration.rs at Workbench c54f796; domain validation stays in identity().
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {ContextConfigurationIntent, ContextConfigurationSeedIntent} from './context-configuration.mts';
import type {ContextConfigurationEnvironmentRequest} from './context-configuration.mts';

interface SeedFields {operationId: string; conversationId: string; expectedEpoch: string;}
interface IntentFields extends SeedFields {expectedRevision: bigint; state: JsonValue;}
const seedFields = {
  operationId: {shape: {kind: 'uuid'}}, conversationId: {shape: {kind: 'uuid'}}, expectedEpoch: {shape: {kind: 'uuid'}},
} as const;
export const ContextConfigurationSeedIntentSerde = defineSerde<ContextConfigurationSeedIntent>({
  kind: 'transform', shape: {kind: 'struct', denyUnknown: true, fields: seedFields},
  decode(value) {
    const fields = value as SeedFields;
    return new ContextConfigurationSeedIntent(fields.operationId, fields.conversationId, fields.expectedEpoch);
  }, encode: value => value,
});
export const ContextConfigurationIntentSerde = defineSerde<ContextConfigurationIntent>({
  kind: 'transform', shape: {kind: 'struct', denyUnknown: true, fields: {
    ...seedFields, expectedRevision: {shape: {kind: 'i64'}}, state: {shape: {kind: 'json'}},
  }}, decode(value) {
    const fields = value as IntentFields;
    return new ContextConfigurationIntent(fields.operationId, fields.conversationId, fields.expectedEpoch, fields.expectedRevision, fields.state);
  }, encode: value => value,
});
export const ContextConfigurationEnvironmentRequestSerde = defineSerde<ContextConfigurationEnvironmentRequest>({
  kind: 'struct', denyUnknown: true, fields: {
    operationId: {shape: {kind: 'uuid'}}, conversationId: {shape: {kind: 'uuid'}},
  },
});
