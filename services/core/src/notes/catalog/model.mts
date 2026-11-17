// Original catalog/model.rs public contracts forward the single versioned SDK declaration.
import {note_catalog_query} from '@research-assistant/workbench-backend-sdk';
export type PageCatalogQuery = note_catalog_query.PageCatalogQuery;
export type PageCatalogSort = note_catalog_query.PageCatalogSort;
export const PageCatalogQuerySerde = note_catalog_query.PageCatalogQuerySerde;
export const PageCatalogSortSerde = note_catalog_query.PageCatalogSortSerde;
export * from './model.wire.mts';
