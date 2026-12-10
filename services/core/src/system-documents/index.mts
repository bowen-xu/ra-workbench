// Original system_documents/mod.rs public owner surface.
export * as approvals from './approvals.mts';
export * as backend from './backend.mts';
export * as commands from './commands.mts';
export {idFromPath as documentIdFromPath, registerDefinitionsForRoot, definitionsForRoot, EMPTY_DEFINITIONS} from './registry.mts';
export type {Definition} from './registry.mts';
export {DocumentSerde, prompt, read, skillOverride, write} from './storage.mts';
export type {Document} from './storage.mts';
