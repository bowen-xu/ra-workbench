// Original agent/paper_portrait.rs, c54f796: body composition does not own a connection or SQL grant.
import type {Connection} from '../storage/connection.mts';
export class PaperPortraitError extends Error {constructor(readonly kind: 'Unavailable' | 'SourceUnavailable') {super(kind);}}
export type PaperPortraitSource = (connection: Connection, paper: string) => Promise<string>;
