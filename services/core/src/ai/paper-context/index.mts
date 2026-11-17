// Original core/ai/paper_context/mod.rs, Workbench c54f796.
import type {Connection} from '../../storage/connection.mts';
import type {PaperReadingSource} from '../paper-reading-source.mts';
import type {PaperAiReadingPrepareResult} from '../paper-reading-contracts.mts';
import type {StoredImageAsset} from '../reading-contracts.mts';
export {PaperContextSnapshot, PreparedPaperContext} from '../paper-reading-contracts.mts';
export type {StoredImageAsset};
export * as agentPreview from './agent-preview.mts';
export * as prepare from './prepare.mts';
export * as preview from './preview.mts';
export function buildPaperContext(source: PaperReadingSource, db: Connection, paper: string, attachments: readonly string[]) {return source.build(db, paper, attachments);}
export function persistSnapshot(source: PaperReadingSource, db: Connection, paper: string, prepared: PaperAiReadingPrepareResult, assets: ReadonlyMap<string, StoredImageAsset>) {return source.persist(db, paper, prepared, assets);}
export function loadSnapshot(source: PaperReadingSource, db: Connection, id: string) {return source.load(db, id);}
