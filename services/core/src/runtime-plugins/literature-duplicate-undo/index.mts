// Original Core-owned undo transaction consumes only immutable Native preparation.
export * as commands from './commands.mts';
export {apply,checkPlan} from './execute.mts';
export {capture} from './load.mts';
export type {CapturedUndo} from './load.mts';
export {UndoProblem,UndoFailure} from './outcome.mts';
export type {UndoCause,UndoOutcome,UndoPhase,UndoJsonCodec} from './outcome.mts';
export {UndoResources} from './resources.mts';
