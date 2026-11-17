import * as assembly from './assembly.mts';
import * as formula from './formula.mts';
import * as json from './json-provenance.mts';
import * as text from './text-provenance.mts';
import * as consumers from './transparent-consumers.mts';
import { BufferedCancellation, bufferedHooks, drainStoppedPool } from './buffered-cancellation.mts';
export { unescapeText } from './text-provenance.mts';

/** Project additions are installed into the original engine at their exact owners. */
export function createApplicationPatches() {
  return { assembly, formula, json, text, consumers,
    buffered: { control: new BufferedCancellation(), hooks: bufferedHooks, drainStoppedPool } };
}
export type ApplicationPatches = ReturnType<typeof createApplicationPatches>;
