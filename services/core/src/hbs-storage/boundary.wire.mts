/** Original boundary.rs HbsOutcome Serialize derivation, Workbench c54f796. */
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import type {HbsOutcome} from './boundary.mts';
export type {HbsOutcome} from './boundary.mts';
export const HbsOutcomeSerde = defineSerde<HbsOutcome>({kind: 'enum', variants: [
  {name: 'notStarted', shape: {kind: 'unit'}, unit: true}, {name: 'rolledBack', shape: {kind: 'unit'}, unit: true}, {name: 'committed', shape: {kind: 'unit'}, unit: true}, {name: 'unknown', shape: {kind: 'unit'}, unit: true},
]});
