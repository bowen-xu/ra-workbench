// Original reference_records/acceptance.rs. Borrow the original reviewed transaction; never commit here.
import {randomUUID} from 'node:crypto';
import type {ReferencePromotionPlanV1} from '@research-assistant/workbench-backend-sdk/candidate-review/reference';
import type {Connection} from '../../storage/connection.mts';
import type {RuntimePluginCatalog, RuntimePluginPackage} from '../index.mts';
import {loadText} from '../data.mts';
const ASSETS = [['reference-records-ai-insert.v1.sql', '754d28131b84e49f21ac2a8442c8f966139b0925670b927d5a3e2988d5789426'], ['reference-records-ai-revision.v1.sql', 'e7e5ff6830d77f456fcf000aa85151ea33a7ffc7c50ed910fe4599b10f631e92'], ['reference-records-anchor-belongs.v1.sql', '61ecf08567083debd6e54a8563fef4db418e460ed028c6fafd38637f8574a9ad']] as const;
export class ReferenceAcceptanceError extends Error {constructor(readonly kind: 'Database' | 'AnchorOwnership', readonly original?: unknown) {super(kind === 'AnchorOwnership' ? '参考条目来源必须属于当前文献' : original instanceof Error ? original.message : String(original)); this.name = 'ReferenceAcceptanceError';}}
export class ReferenceAcceptanceSql {
  private constructor(private readonly statements: readonly [string, string, string]) {}
  static async load(catalog: RuntimePluginCatalog, package_: RuntimePluginPackage): Promise<ReferenceAcceptanceSql> {const statements: string[] = []; for (const [name, hash] of ASSETS) statements.push(await loadText(catalog, package_, 'literature_library', 'data/' + name, hash)); if (statements.length !== 3 || statements[0] === undefined || statements[1] === undefined || statements[2] === undefined) throw new Error('three fixed acceptance assets'); return new ReferenceAcceptanceSql([statements[0], statements[1], statements[2]]);}
  async apply(tx: Connection, plan: ReferencePromotionPlanV1): Promise<readonly [string, bigint]> {
    const draft = plan.record.draft; let belongs;
    try {const row = await tx.get(this.statements[2].replace(/\n+$/u, ''), draft.sourceAnchorId, draft.citingPaperId); if (row === undefined) throw new Error('query_returned_no_rows'); const value = Object.values(row)[0]; if (typeof value !== 'number' && typeof value !== 'bigint') throw new Error('invalid_column_type'); belongs = value !== 0 && value !== 0n;} catch (cause) {throw new ReferenceAcceptanceError('Database', cause);}
    if (!belongs) throw new ReferenceAcceptanceError('AnchorOwnership'); const id = randomUUID();
    try {await tx.run(this.statements[0].replace(/\n+$/u, ''), id, draft.citingPaperId, draft.sourceAnchorId, plan.record.rawText, plan.record.fieldsJson, draft.parseState, plan.provenanceKind); await tx.run(this.statements[1].replace(/\n+$/u, ''), randomUUID(), id, plan.record.snapshotJson);} catch (cause) {throw new ReferenceAcceptanceError('Database', cause);} return [id, 1n];
  }
}
