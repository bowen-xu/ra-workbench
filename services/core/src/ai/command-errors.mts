import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import {AiCommandErrorSerde} from './error.mts';
import type {CaptureTechnicalError} from './knowledge-contracts.mts';

/** Original CaptureTechnicalError flattens the same AiCommandError owner. */
export const CaptureTechnicalErrorSerde = defineSerde<CaptureTechnicalError>({kind: 'struct', denyUnknown: false, fields: {
  error: {shape: {kind: 'ref', resolve: () => AiCommandErrorSerde.shape}, flatten: true},
  currentRevision: {shape: {kind: 'option', item: {kind: 'i64'}}, skipNone: true},
}});
