import {RuntimePluginError} from './index.mts';
// Original core/runtime_plugins/context_catalog.rs; borrows the caller's connection.
import {ContextCatalogReadError, ContextCatalogFailure, type ContextCatalogEntries, type PaperCatalogReader} from '../agent/context-catalog.mts';
import {readOnConnection, PluginDataError} from '../data-interface/plugin-resources.mts';
import type {Connection} from '../storage/connection.mts';
import type {RuntimePluginCatalog, RuntimePluginPackage} from './index.mts';
import {AcceptedDataResource} from './data.mts';
const MESSAGE = '文献上下文目录来源不可用。';
const TEXT = {dataType: 'text', nullable: false} as const;
export class ContextCatalogResources implements PaperCatalogReader {
  private constructor(private readonly papers: AcceptedDataResource, private readonly attachments: AcceptedDataResource) {}
  static async load(catalog: RuntimePluginCatalog, package_: RuntimePluginPackage): Promise<ContextCatalogResources> {
    const load = async (name: string, sha256: string) => {
      const id = `literature.context-catalog.${name}`;
      try {return await AcceptedDataResource.load(catalog, package_, 'literature_library', `data/context-catalog-${name}.v1.sql`, {id, version: 1, sha256, access: 'read', parameters: [TEXT], columns: [TEXT, TEXT]});}
      catch (cause) {throw resourceFailure(cause, package_.packageKey, id);}
    };
    return new ContextCatalogResources(await load('papers', '248da1be21fc97b914c0631a2fe59353ac80849471fe7e8d6072ff0d1ed5e7f6'), await load('pdf-attachments', 'e9bffd3fa0ece61539bd06341b6a659725c686f43733074fe81dcbc7f4c13be4'));
  }
  private static async pairs(resource: AcceptedDataResource, db: Connection, key: string): Promise<ContextCatalogEntries> {
    let rows;
    try {rows = await readOnConnection(db, resource, {id: resource.grant().id, version: 1, arguments: [{kind: 'text', value: key}]}, 'all', ['String', 'String']);}
    catch (cause) {throw dataFailure(cause);}
    return rows.rows.map(row => {
      if (row.length === 2 && row[0]?.kind === 'text' && row[1]?.kind === 'text') return [row[0].value, row[1].value] as const;
      throw nativeFailure({code: 'plugin_data_result_incompatible', packageKey: resource.packageKey(), phase: 'read', safeCause: 'context_catalog_data_shape', resourceId: resource.grant().id, resourceVersion: 1});
    });
  }
  searchPapers(db: Connection, query: string): Promise<ContextCatalogEntries> {return ContextCatalogResources.pairs(this.papers, db, query);}
  listPdfAttachments(db: Connection, paper: string): Promise<ContextCatalogEntries> {return ContextCatalogResources.pairs(this.attachments, db, paper);}
}
function nativeFailure(value: {code: string; packageKey: string; phase: string; safeCause: string; resourceId?: string; resourceVersion?: number; sqliteCode?: string; sqliteExtendedCode?: number}): ContextCatalogReadError {
  return new ContextCatalogReadError('Native', new ContextCatalogFailure({...value, message: MESSAGE, resourceId: value.resourceId ?? null, resourceVersion: value.resourceVersion ?? null, sqliteCode: value.sqliteCode ?? null, sqliteExtendedCode: value.sqliteExtendedCode ?? null}));
}
export function admissionFailure(code: string, packageKey: string): ContextCatalogReadError {return nativeFailure({code, packageKey, phase: 'admission', safeCause: code});}
function resourceFailure(error: unknown, packageKey: string, id: string): ContextCatalogReadError {if (!(error instanceof RuntimePluginError)) throw error; return nativeFailure({code: error.code, packageKey, phase: 'resource', safeCause: error.code, resourceId: id, resourceVersion: 1});}
function dataFailure(error: unknown): ContextCatalogReadError {if (!(error instanceof PluginDataError)) throw error; return nativeFailure({code: error.code, packageKey: error.packageKey, phase: 'read', safeCause: error.safeCause, resourceId: error.resourceId, resourceVersion: error.resourceVersion, ...(error.sqliteCode === undefined ? {} : {sqliteCode: error.sqliteCode}), ...(error.sqliteExtendedCode === undefined ? {} : {sqliteExtendedCode: error.sqliteExtendedCode})});}
