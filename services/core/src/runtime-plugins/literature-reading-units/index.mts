// Original reading_units/mod.rs. Fixed manual adapter retains original SQL/log and Note owners.
export * as accepted from './accepted.mts'; export * as commands from './commands.mts'; export * as confirmation from './confirmation.mts';
export {apply, checkPreparation} from './execute.mts';
export {ReadingUnitFailure} from './failure.mts'; export type {ReadingUnitOutcome, ReadingUnitProblem} from './failure.mts';
export {ReadingUnitResources} from './resources.mts';
export type {ReadingUnitRequestV1 as ReadingUnitRequest} from '@research-assistant/workbench-backend-sdk/reading-units';
import type {StructuredReadingUnit} from '@research-assistant/workbench-backend-sdk/reading-units';
export type ReadingUnitResult = {kind: 'units'; value: StructuredReadingUnit[]} | {kind: 'unit'; value: StructuredReadingUnit};
