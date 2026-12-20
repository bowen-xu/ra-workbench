// Original context_session result declarations at Workbench c54f796.
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import {CatalogMutationProofDtoSerde} from '../catalog-commands.mts';
import {SqlImmediateDiagnosticSerde} from '../../data-interface/sql-immediate/types.mts';
import {SteeringHandoffIntentSerde} from '../../data-interface/sql-immediate/steering-handoff.mts';
import {StartResponseSerde} from '../submission-response.mts';
import {StoredConfigurationSerde} from './configuration.mts';
import type {SaveStatus, ConfigurationEnvironment} from './configuration.mts';
import {PreviewSerde, PrepareRequestSerde} from './index.mts';
import type {Response as PrepareStatusResponse, Status as PrepareStatus} from './prepare-status.mts';
import {RequestSerde} from './start.mts';
import type {StartStatus, StartStatusResponse} from './start.mts';
import type {HandoffItem, HandoffPage, HandoffResolution} from './steering.mts';

export const SaveStatusSerde = defineSerde<SaveStatus>({kind: 'enum', tag: 'type', variants: [
  {name: 'committed', shape: {kind: 'struct', denyUnknown: false, fields: {proof: {shape: CatalogMutationProofDtoSerde.shape}}}},
  {name: 'noSqlReceipt', shape: {kind: 'struct', denyUnknown: false, fields: {
    epoch: {shape: {kind: 'uuid'}}, sqlFence: {shape: {kind: 'string'}}, closed: {shape: {kind: 'bool'}},
  }}},
  {name: 'unconfirmed', shape: {kind: 'struct', denyUnknown: false, fields: {
    epoch: {shape: {kind: 'uuid'}}, sqlFence: {shape: {kind: 'string'}}, blocked: {shape: {kind: 'bool'}},
    closed: {shape: {kind: 'bool'}}, reason: {shape: {kind: 'string'}},
  }}},
]});
export const ConfigurationEnvironmentSerde = defineSerde<ConfigurationEnvironment>({kind: 'struct', denyUnknown: false, fields: {
  schemaVersion: {shape: {kind: 'u8'}}, operationId: {shape: {kind: 'uuid'}}, conversationId: {shape: {kind: 'uuid'}},
  epoch: {shape: {kind: 'uuid'}}, sqlFence: {shape: {kind: 'string'}},
  configuration: {shape: {kind: 'option', item: StoredConfigurationSerde.shape}},
}});
export const PrepareStatusSerde = defineSerde<PrepareStatus>({kind: 'enum', tag: 'type', variants: [
  {name: 'committed', shape: {kind: 'struct', denyUnknown: false, fields: {
    proof: {shape: CatalogMutationProofDtoSerde.shape}, result: {shape: PreviewSerde.shape},
  }}},
  {name: 'unconfirmed', shape: {kind: 'struct', denyUnknown: false, fields: {detail: {shape: SqlImmediateDiagnosticSerde.shape}}}},
]});
export const PrepareStatusResponseSerde = defineSerde<PrepareStatusResponse>({kind: 'struct', denyUnknown: false, fields: {
  schemaVersion: {shape: {kind: 'u8'}}, intent: {shape: PrepareRequestSerde.shape},
  expectedEpoch: {shape: {kind: 'option', item: {kind: 'uuid'}}}, status: {shape: PrepareStatusSerde.shape},
}});
export const StartStatusSerde = defineSerde<StartStatus>({kind: 'enum', tag: 'type', variants: [
  {name: 'admitted', shape: {kind: 'struct', denyUnknown: false, fields: {preview: {shape: PreviewSerde.shape}}}},
  ...['started', 'startedUnobserved', 'startedSettled', 'legacyStartedSettled', 'legacyStartedObserved'].map(name => ({
    name, shape: {kind: 'struct', denyUnknown: false, fields: {result: {shape: StartResponseSerde.shape}}},
  } as const)),
  {name: 'unconfirmed', shape: {kind: 'struct', denyUnknown: false, fields: {detail: {shape: SqlImmediateDiagnosticSerde.shape}}}},
]});
export const StartStatusResponseSerde = defineSerde<StartStatusResponse>({kind: 'struct', denyUnknown: false, fields: {
  schemaVersion: {shape: {kind: 'u8'}}, intent: {shape: RequestSerde.shape}, expectedEpoch: {shape: {kind: 'uuid'}},
  status: {shape: StartStatusSerde.shape},
}});
export const HandoffItemSerde = defineSerde<HandoffItem>({kind: 'struct', denyUnknown: false, fields: {
  intent: {shape: SteeringHandoffIntentSerde.shape}, proof: {shape: CatalogMutationProofDtoSerde.shape},
  history: {shape: {kind: 'enum', variants: ['unconfirmed', 'confirmed', 'incompleteOrConflicting'].map(name => ({name, unit: true, shape: {kind: 'unit'}}))}},
}});
export const HandoffPageSerde = defineSerde<HandoffPage>({kind: 'struct', denyUnknown: false, fields: {
  schemaVersion: {shape: {kind: 'u8'}}, conversationId: {shape: {kind: 'uuid'}}, epoch: {shape: {kind: 'uuid'}},
  items: {shape: {kind: 'array', item: HandoffItemSerde.shape}},
}});
export const HandoffResolutionSerde = defineSerde<HandoffResolution>({kind: 'struct', denyUnknown: false, fields: {
  status: {shape: {kind: 'string'}}, proof: {shape: {kind: 'option', item: CatalogMutationProofDtoSerde.shape}},
}});
