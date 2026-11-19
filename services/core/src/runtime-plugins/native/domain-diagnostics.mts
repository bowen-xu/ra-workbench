// Original Core error owners enter the existing finite Native fields through their same wire codecs.
import {encodeJsonValue, type JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {writeShape, type Serde} from '@research-assistant/workbench-backend-sdk/serde';
import type {BootstrapProblem, BootstrapOutcome} from '../literature-nal-bootstrap/outcome.mts';
import {BootstrapProblemSerde, BootstrapOutcomeSerde} from '../literature-nal-bootstrap/outcome.wire.mts';
import type {MutationProblem, MutationOutcome} from '../literature-nal-mutation/outcome.mts';
import {MutationProblemSerde, MutationOutcomeSerde} from '../literature-nal-mutation/outcome.wire.mts';
import type {AnnotationProblem, AnnotationOutcome} from '../literature-nal-annotation/outcome.mts';
import {AnnotationProblemSerde, AnnotationOutcomeSerde} from '../literature-nal-annotation/outcome.wire.mts';
import type {SafeDatabaseError} from './safe-database-error.mts';
import {SafeDatabaseErrorSerde} from './safe-database-error.wire.mts';

/** The closure retains the original owner; its non-enumerable serializer preserves skip-none and integer rules. */
function owned<Value extends object>(read: () => JsonValue, serde: Serde<Value>): Value {
  const dto = serde.decode(encodeJsonValue(read()));
  Object.defineProperty(dto, 'toJSON', {value: read});
  return dto;
}
export function bootstrapProblem(value: BootstrapProblem) {return owned(() => value.toJSON(), BootstrapProblemSerde);}
export function bootstrapOutcome(value: BootstrapOutcome) {return owned(() => writeShape(BootstrapOutcomeSerde.shape, value), BootstrapOutcomeSerde);}
export function mutationProblem(value: MutationProblem) {return owned(() => value.toJSON(), MutationProblemSerde);}
export function mutationOutcome(value: MutationOutcome) {return owned(() => writeShape(MutationOutcomeSerde.shape, value), MutationOutcomeSerde);}
export function annotationProblem(value: AnnotationProblem) {return owned(() => value.toJSON(), AnnotationProblemSerde);}
export function annotationOutcome(value: AnnotationOutcome) {return owned(() => writeShape(AnnotationOutcomeSerde.shape, value), AnnotationOutcomeSerde);}
export function databaseError(value: SafeDatabaseError | null) {return value === null ? null : owned(() => writeShape(SafeDatabaseErrorSerde.shape, value), SafeDatabaseErrorSerde);}
