/** Original diagnostics.rs generic Serialize boundary, Workbench c54f796. */
import {defineSerde, type Serde} from '@research-assistant/workbench-backend-sdk/serde';
import {HbsOutcomeSerde} from '../../hbs-storage/boundary.wire.mts';
import type {StorageMutationDiagnostic, StorageMutationOutcome} from './diagnostics.mts';
import {SafeDatabaseErrorSerde} from './safe-database-error.wire.mts';
export type {StorageMutationDiagnostic, StorageMutationOutcome} from './diagnostics.mts';

/** The outcome codec is selected by the original concrete generic instantiation. */
export function storageMutationDiagnosticSerde<Outcome>(outcome: Serde<Outcome>): Serde<StorageMutationDiagnostic<Outcome>> {
  return defineSerde<StorageMutationDiagnostic<Outcome>>({kind: 'struct', denyUnknown: false, fields: {
    phase: {shape: {kind: 'string'}}, outcome: {shape: outcome.shape},
    objectId: {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true},
    revision: {shape: {kind: 'option', item: {kind: 'i64'}}, skipNone: true},
    databaseError: {shape: {kind: 'option', item: {kind: 'ref', resolve: () => SafeDatabaseErrorSerde.shape}}, skipNone: true},
    rollbackError: {shape: {kind: 'option', item: {kind: 'ref', resolve: () => SafeDatabaseErrorSerde.shape}}, skipNone: true},
  }});
}
export const StorageMutationDiagnosticSerde = storageMutationDiagnosticSerde(HbsOutcomeSerde);
export const StorageMutationOutcomeSerde = defineSerde<StorageMutationOutcome>({kind: 'enum', variants: [
  {name: 'notStarted', shape: {kind: 'unit'}, unit: true},
  {name: 'rolledBack', shape: {kind: 'unit'}, unit: true},
  {name: 'committed', shape: {kind: 'unit'}, unit: true},
  {name: 'unknown', shape: {kind: 'unit'}, unit: true},
  {name: 'statementFailed', shape: {kind: 'unit'}, unit: true},
]});
