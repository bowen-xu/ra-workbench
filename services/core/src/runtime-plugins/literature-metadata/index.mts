// Original literature_metadata/mod.rs. Core storage adapters for the same five consumers.
export * as binding from './binding.mts';
export * as capture from './capture.mts';
export * as commands from './commands.mts';
export {apply} from './execute.mts';
export type {MetadataExecution} from './execute.mts';
export {MetadataFailure} from './outcome.mts';
export type {MetadataPhaseOutcome, MetadataProblem} from './outcome.mts';
export {MetadataResources} from './resources.mts';
