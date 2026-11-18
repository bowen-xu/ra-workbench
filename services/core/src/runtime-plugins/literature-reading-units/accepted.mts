// Original reading_units/accepted.rs. Borrow the original caller's transaction; do not create another owner.
import {randomUUID} from 'node:crypto';
import {rustTrim} from '@research-assistant/agent-core/primitives';
import {encodeCanonicalJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {AcceptedReadingUnitV1} from '@research-assistant/workbench-backend-sdk/reading-units/accepted';
import {AiError} from '../../ai/error.mts';
import type {Connection} from '../../storage/connection.mts';
import type {RuntimePluginCatalog, RuntimePluginPackage} from '../index.mts';
import {loadText} from '../data.mts';
const ASSETS = [['reading-unit-accepted-insert.v1.sql', '90e3d1280361df0ae6a81f95fed5323e0b9757b3ccabc6de98032e2a08cd1a91'], ['reading-unit-accepted-evidence.v1.sql', '3aef45b98e7e95fded7398238b06d4561eb54376558a3ed9b0887300cf3baa60'], ['nal-bootstrap-research-revision-insert.v1.sql', '1a31986a2e74182d3f5a70491fec1feda7cde5cd3cefd8d4ffb5723608393e9d']] as const;
export class ReadingUnitAcceptanceSql {
  private constructor(private readonly statements: readonly [string, string, string]) {}
  static async load(catalog: RuntimePluginCatalog, package_: RuntimePluginPackage): Promise<ReadingUnitAcceptanceSql> {const statements: string[] = []; for (const [name, hash] of ASSETS) statements.push(await loadText(catalog, package_, 'literature_library', `data/${name}`, hash)); return new ReadingUnitAcceptanceSql(statements as [string, string, string]);}
  async apply<E = AiError>(tx: Connection, draft: AcceptedReadingUnitV1, validate: (draft: AcceptedReadingUnitV1) => void | Promise<void>, fromAi: (error: AiError) => E = error => error as E): Promise<readonly [string, bigint]> {
    await validate(draft); const title = rustTrim(draft.title), body = rustTrim(draft.body), id = randomUUID(); try {await tx.run(trim(this.statements[0]), [id, draft.projectId, draft.paperId, draft.unitKind, title, body, draft.provenanceKind, draft.epistemicRole]);} catch (cause) {throw fromAi(AiError.fromDatabase(cause));}
    for (const anchor of draft.anchorIds) try {await tx.run(trim(this.statements[1]), [randomUUID(), id, anchor, `AI candidate ${draft.candidateId} revision ${draft.candidateRevision} reviewed by human`]);} catch (cause) {throw fromAi(AiError.fromDatabase(cause));}
    const snapshot = {id, projectId: draft.projectId, paperId: draft.paperId, unitKind: draft.unitKind, title, body, provenanceKind: draft.provenanceKind, epistemicRole: draft.epistemicRole, revision: 1n, acceptedFrom: {candidateId: draft.candidateId, candidateRevision: draft.candidateRevision}};
    try {await tx.run(trim(this.statements[2]), [randomUUID(), 'reading_unit', id, 1n, Buffer.from(encodeCanonicalJsonValue(snapshot)).toString(), 'ai_review', 'accepted_ai_candidate']);} catch (cause) {throw fromAi(AiError.fromDatabase(cause));} return [id, 1n];
  }
}
function trim(sql: string): string {return sql.replace(/\n+$/u, '');}
