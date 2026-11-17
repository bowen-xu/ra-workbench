/** One-time generated Serde boundary from apps/desktop/src-tauri/src/core/notes/catalog/model.rs at c54f79601cc6bd5fb778b939535a4ef95dd32d70. */
import type {JsonValue} from "@research-assistant/workbench-backend-sdk/json-wire";
import type {SerdeResult, Serde, Shape} from "@research-assistant/workbench-backend-sdk/serde";
import {defineSerde} from "@research-assistant/workbench-backend-sdk/serde";

export interface PageCatalogPage {
  readonly "items": readonly (PageCatalogItem)[];
  readonly "revision": bigint;
  readonly "nextCursor": (string | null);
}

export const PageCatalogPageSerde = defineSerde<PageCatalogPage>({kind:'struct',denyUnknown:false,fields:{
  "items": {shape: {kind: 'array', item: {kind: 'ref', resolve: () => PageCatalogItemSerde.shape}}},
  "revision": {shape: {kind: 'i64'}},
  "nextCursor": {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true}
}});

export interface PageCatalogItem {
  readonly "id": string;
  readonly "title": string;
  readonly "snippet": string;
  readonly "category": string;
  readonly "owner": (PageCatalogOwner | null);
  readonly "sourceLabel": (string | null);
  readonly "updatedAt": string;
  readonly "status": string;
  readonly "isFavorite": boolean;
  readonly "favoritePosition": (bigint | null);
  readonly "target": PageCatalogTarget;
}

export const PageCatalogItemSerde = defineSerde<PageCatalogItem>({kind:'struct',denyUnknown:false,fields:{
  "id": {shape: {kind: 'string'}},
  "title": {shape: {kind: 'string'}},
  "snippet": {shape: {kind: 'string'}},
  "category": {shape: {kind: 'string'}},
  "owner": {shape: {kind: 'option', item: {kind: 'ref', resolve: () => PageCatalogOwnerSerde.shape}}, skipNone: true},
  "sourceLabel": {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true},
  "updatedAt": {shape: {kind: 'string'}},
  "status": {shape: {kind: 'string'}},
  "isFavorite": {shape: {kind: 'bool'}},
  "favoritePosition": {shape: {kind: 'option', item: {kind: 'i64'}}, skipNone: true},
  "target": {shape: {kind: 'ref', resolve: () => PageCatalogTargetSerde.shape}}
}});

export interface PageCatalogOwner {
  readonly "kind": string;
  readonly "id": string;
  readonly "label": string;
}

export const PageCatalogOwnerSerde = defineSerde<PageCatalogOwner>({kind:'struct',denyUnknown:false,fields:{
  "kind": {shape: {kind: 'string'}},
  "id": {shape: {kind: 'string'}},
  "label": {shape: {kind: 'string'}}
}});

export type PageCatalogTarget =
  {readonly "kind": "page"; readonly "pageId": string}
  | {readonly "kind": "reading"; readonly "pageId": string; readonly "noteId": string};

export const PageCatalogTargetSerde = defineSerde<PageCatalogTarget>({kind:'enum',tag:"kind",variants:[
{name:"page",shape:{kind:'struct',denyUnknown:false,fields:{
  "pageId": {shape: {kind: 'string'}}
}}},
{name:"reading",shape:{kind:'struct',denyUnknown:false,fields:{
  "pageId": {shape: {kind: 'string'}},
  "noteId": {shape: {kind: 'string'}}
}}}
]});

export interface PageCatalogCursor {
  readonly "schema": number;
  readonly "revision": bigint;
  readonly "category": string;
  readonly "view": string;
  readonly "updatedAt": string;
  readonly "id": string;
  readonly "favoritePosition": bigint;
}

export const PageCatalogCursorSerde = defineSerde<PageCatalogCursor>({kind:'struct',denyUnknown:true,fields:{
  "schema": {shape: {kind: 'u8'}},
  "revision": {shape: {kind: 'i64'}},
  "category": {shape: {kind: 'string'}},
  "view": {shape: {kind: 'string'}},
  "updatedAt": {shape: {kind: 'string'}},
  "id": {shape: {kind: 'string'}},
  "favoritePosition": {shape: {kind: 'i64'}}
}});
