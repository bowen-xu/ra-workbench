// Original agent/paper_metadata.rs, c54f796: required source on caller-owned SQL snapshot.
import type {Connection} from '../storage/connection.mts';
export class PaperMetadataError extends Error {constructor(readonly kind: 'SourceUnavailable' | 'Unavailable') {super(kind);}}
export type PaperMetadataSource = (connection: Connection, paper: string) => Promise<string>;
