// Original confirmation/anchors.rs. Core generates identities; Native supplies literal quote interpretation.
import {randomUUID} from 'node:crypto';
import type {SerdeResult} from '@research-assistant/workbench-backend-sdk/serde';
import type {CandidateValidationError} from '@research-assistant/workbench-backend-sdk/candidate-contracts';
import type {FieldAnchorV1} from '@research-assistant/workbench-backend-sdk/paper-confirmation/field';
import {AiError} from '../../../ai/error.mts';
import type {Connection} from '../../../storage/connection.mts';
import type {RuntimePluginCatalog, RuntimePluginPackage} from '../../index.mts';
import {loadText} from '../../data.mts';
export class ConfirmationAnchorSql {
  private constructor(private readonly sql: string) {}
  static async load(catalog: RuntimePluginCatalog, package_: RuntimePluginPackage): Promise<ConfirmationAnchorSql> {return new ConfirmationAnchorSql(await loadText(catalog, package_, 'literature_library', 'data/paper-confirmation-anchor-insert.v1.sql', '390a50f64984c96909a5172aa8d12f8acef57ede2ee7a74369863954a931711f'));}
  async apply(tx: Connection, actions: readonly SerdeResult<FieldAnchorV1, CandidateValidationError>[]): Promise<string[]> {
    const anchors: string[] = []; for (const result of actions) {if ('Err' in result) throw AiError.fromCandidateValidation(result.Err); const action = result.Ok; if (action.kind === 'existing') anchors.push(action.id); else {const id = randomUUID(); try {await tx.run(this.sql.replace(/\n+$/u, ''), [id, action.paperId, action.attachmentId, action.contentSha256, action.pageIndex, action.pageLabel, action.quote, action.prefix, action.suffix]);} catch (cause) {throw AiError.fromDatabase(cause);} anchors.push(id);}} return anchors;
  }
}
