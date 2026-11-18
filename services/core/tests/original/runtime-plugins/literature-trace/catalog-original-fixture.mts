/** Original service/catalog/tests.rs item/success/ids helpers; canonical Catalog serde is the only DTO decoder. */
import {encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {CatalogItemSerde, type CatalogItem, type CatalogProjectionOutcome} from '@research-assistant/workbench-backend-sdk/catalog';
export function item(id: string): CatalogItem {
  return CatalogItemSerde.decode(encodeJsonValue({id, itemType: 'journalArticle', title: 'Synthetic title', abstractText: 'Synthetic abstract', issuedYear: 2026n, containerTitle: 'Journal', conferenceName: '', proceedingsTitle: '', place: '', volume: '1', issue: '2', pages: '3–4', doi: '10.synthetic/example', url: '', language: 'zh', bibtexKey: 'synthetic', rawBibtex: '@article{synthetic}', readingStatus: 'unread', creators: [{familyName: 'Example', givenName: 'A', literalName: '', role: 'author'}], tags: ['synthetic'], attachments: [{id: 'attachment', displayName: 'synthetic.pdf', mimeType: 'application/pdf', byteSize: 123n, contentSha256: 'synthetic-hash'}], projectIds: ['project'], metadataSources: [{fieldName: 'title', sourceKind: 'manual', confirmedByUser: true}], trashedAt: null, createdAt: 'synthetic-created', updatedAt: 'synthetic-updated'}));
}
export function success(ids_: readonly string[]): CatalogProjectionOutcome {return {kind: 'success', items: ids_.map(item)};}
export function ids(values: readonly string[]): string[] {return [...values];}
