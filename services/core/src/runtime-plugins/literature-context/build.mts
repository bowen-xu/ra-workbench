// Original context/build.rs. Owned raw parse witnesses are retained alongside the same source facts.
import type {ContextAttachmentV1} from '@research-assistant/workbench-backend-sdk/paper-context';
import type {Connection} from '../../storage/connection.mts';
import {PaperReadingFacts, ReadingSupportError} from '../../ai/reading-support.mts';
import {PaperContextResources, text, type BuildCapture} from '../literature-context.mts';
import {Resource as R} from './specs.mts';
import * as failure from './failure.mts';
export async function captureBuild(owner: PaperContextResources, db: Connection, paper: string, attachmentIds: readonly string[]): Promise<BuildCapture> {
  const exists = await owner.read(db, R.AttachmentsPaperExists, [text(paper)], 'firstOptional'), present = exists.rows[0]; if (present?.length !== 1 || present[0]?.kind !== 'integer' || present[0].value === 0n) throw failure.invalid('找不到当前文献');
  const resolved = [];
  if (attachmentIds.length === 0) resolved.push(...(await owner.read(db, R.AttachmentsAll, [text(paper)], 'all')).rows);
  else for (const id of attachmentIds) {const row = (await owner.read(db, R.AttachmentsExact, [text(id), text(paper)], 'firstOptional')).rows[0]; if (row === undefined) throw failure.invalid('来源 PDF 不属于当前文献'); resolved.push(row);}
  if (resolved.length === 0) throw failure.invalid('当前文献没有可用于 AI 阅读的 PDF 附件');
  const facts = new PaperReadingFacts(db), attachments: ContextAttachmentV1[] = [], parseSources: (string | null)[] = [];
  for (const row of resolved) {
    if (row.length !== 3 || row[0]?.kind !== 'text' || row[1]?.kind !== 'text' || row[2]?.kind !== 'text') throw owner.shape(R.AttachmentsAll); const id = row[0].value, name = row[1].value, sha = row[2].value; let parsed, stale = false;
    try {parsed = await facts.latestParseRunWithSource(id, sha); if (parsed === null) stale = await facts.hasStaleParseRun(id);} catch (cause) {if (!(cause instanceof ReadingSupportError)) throw cause; throw failure.ai(cause.intoAiError());}
    parseSources.push(parsed?.[1] ?? null); attachments.push({id, displayName: name, contentSha256: sha, parse: parsed === null ? null : {id: parsed[0].id, jsonContent: parsed[0].jsonContent}, hasStaleParse: stale});
  }
  return {input: {paperId: paper, attachments}, witness: {resolved, parseSources}};
}
