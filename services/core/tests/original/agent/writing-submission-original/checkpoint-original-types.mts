// Raw original json! checkpoints retain integer tokens and mutable malformed-case fields.
import type {DocumentCheckpoint} from '../../../../src/agent/writing-checkpoint-contracts.mts';
import type {Mutable} from '../model-contracts-original/fixture.mts';
export type Checkpoint=Mutable<Omit<DocumentCheckpoint,'schemaVersion'>>&{schemaVersion:bigint};
