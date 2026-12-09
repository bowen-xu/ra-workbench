// Original catalog/model.rs public contracts, owned by Core's notes catalog.
import {defineSerde, type Serde} from '@research-assistant/workbench-backend-sdk/serde';

export interface PageCatalogQuery {
  readonly "category": string;
  readonly "view": string;
  readonly "limit": (bigint | null);
  readonly "cursor": (string | null);
  readonly "search": (string | null);
  readonly "sort": (PageCatalogSort | null);
}

export const PageCatalogQuerySerde: Serde<PageCatalogQuery> = defineSerde<PageCatalogQuery>({kind:'struct',denyUnknown:true,fields:{
  "category": {shape: {kind: 'string'}},
  "view": {shape: {kind: 'string'}},
  "limit": {shape: {kind: 'option', item: {kind: 'usize'}}},
  "cursor": {shape: {kind: 'option', item: {kind: 'string'}}},
  "search": {shape: {kind: 'option', item: {kind: 'string'}}},
  "sort": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => PageCatalogSortSerde.shape}}}
}});

export interface PageCatalogSort {
  readonly "field": string;
  readonly "direction": string;
}

export const PageCatalogSortSerde: Serde<PageCatalogSort> = defineSerde<PageCatalogSort>({kind:'struct',denyUnknown:true,fields:{
  "field": {shape: {kind: 'string'}},
  "direction": {shape: {kind: 'string'}}
}});

export * from './model.wire.mts';
