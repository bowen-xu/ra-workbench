// Original catalog/save/steps.rs; exact original statement order, values and complete duplicate selectors.
import {randomUUID} from 'node:crypto';
import type {CatalogSavePlan} from '@research-assistant/workbench-backend-sdk/catalog-save';
import type {DataValue} from '@research-assistant/workbench-backend-sdk/data';
import type {Connection} from '../../../storage/connection.mts';
import type {SaveResources} from './resources.mts';
const text = (value: string): DataValue => ({kind: 'text', value}), year = (value: number | null): DataValue => value === null ? {kind: 'null', value: null} : {kind: 'integer', value: BigInt(value)}, uuid = (): DataValue => text(randomUUID());
export async function save(tx: Connection, resources: SaveResources, plan: CatalogSavePlan, itemId: string): Promise<void> {
  const item = plan.item;
  await resources.itemUpsert.write(tx, [text(itemId), text(item.itemType), text(item.title), text(item.abstractText), year(item.issuedYear), text(item.containerTitle), text(item.conferenceName), text(item.proceedingsTitle), text(item.place), text(item.volume), text(item.issue), text(item.pages), text(item.url), text(item.language), text(item.bibtexKey), item.rawBibtex === null ? {kind: 'null', value: null} : text(item.rawBibtex)]);
  await resources.creatorsDelete.write(tx, [text(itemId)]);
  for (const [position, creator] of plan.creators.entries()) {
    const creatorId = uuid(); await resources.creatorInsert.write(tx, [creatorId, text(creator.familyName), text(creator.givenName), text(creator.literalName)]);
    const ordinal = BigInt(position); if (ordinal > 9223372036854775807n) throw resources.itemCreatorInsert.parameterFailure('catalog_creator_position_range');
    await resources.itemCreatorInsert.write(tx, [text(itemId), creatorId, text(creator.role), {kind: 'integer', value: ordinal}]);
  }
  await resources.doiDelete.write(tx, [text(itemId)]);
  if (plan.doi !== null) await resources.doiInsert.write(tx, [uuid(), text(itemId), text(plan.doi.normalized), text(plan.doi.display)]);
  await resources.tagsDelete.write(tx, [text(itemId)]);
  for (const tag of plan.tags) {await resources.tagInsert.write(tx, [uuid(), text(tag)]); await resources.itemTagInsert.write(tx, [text(itemId), text(tag)]);}
  for (const field of plan.provenance.fields) await resources.provenanceUpsert.write(tx, [text(itemId), text(field), text(plan.provenance.sourceKind), {kind: 'integer', value: plan.provenance.confirmedByUser ? 1n : 0n}]);
  await refreshSearch(tx, resources, itemId); await duplicates(tx, resources, plan, itemId);
}
async function duplicates(tx: Connection, resources: SaveResources, plan: CatalogSavePlan, itemId: string): Promise<void> {
  const doiCandidates = await resources.duplicateDoiIds.ids(tx, [text(itemId)]);
  for (const candidate of doiCandidates) await resources.duplicateInsert.write(tx, [uuid(), text(itemId), text(candidate), text(plan.duplicates.doiReason), {kind: 'real', value: plan.duplicates.doiConfidence}]);
  const titleCandidates = await resources.duplicateTitleIds.ids(tx, [text(itemId), text(plan.duplicates.normalizedTitle), year(plan.item.issuedYear)]);
  for (const candidate of titleCandidates) await resources.duplicateInsert.write(tx, [uuid(), text(itemId), text(candidate), text(plan.duplicates.titleReason), {kind: 'real', value: plan.duplicates.titleConfidence}]);
}
export async function refreshSearch(tx: Connection, resources: SaveResources, itemId: string): Promise<void> {await resources.searchDelete.write(tx, [text(itemId)]); await resources.searchInsert.write(tx, [text(itemId)]);}
