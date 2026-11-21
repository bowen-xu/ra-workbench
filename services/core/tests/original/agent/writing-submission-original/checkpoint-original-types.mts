// Raw original json! checkpoints retain integer tokens and mutable malformed-case fields.
import type {DocumentCheckpoint} from '@research-assistant/workbench-backend-sdk/writing-checkpoint';
import type {Mutable} from '../model-contracts-original/fixture.mts';
export type Checkpoint=Mutable<Omit<DocumentCheckpoint,'schemaVersion'>>&{schemaVersion:bigint};
