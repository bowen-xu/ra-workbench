// Original Core startup source composition; independent packages supply finite domain bindings.
import type {AppStoreSources} from '../storage/index.mts';
import {source} from './context-catalog.mts';
import {isAbsolute} from 'node:path';
import {WorkerConnection} from '../storage/native-sqlite/worker-connection.mts';
export function sources(): AppStoreSources {
  const libraryPath = process.env.RESEARCH_ASSISTANT_SQLITE_LIBRARY;
  if (libraryPath === undefined) return {contextCatalogSource: source()};
  // Explicit App-owned candidate resource selection. Packaging and portable
  // resource validation remain separate gates; no renderer/plugin selects it.
  if (!isAbsolute(libraryPath) || libraryPath.includes('\0')) throw new Error('SQLITE_LIBRARY_RESOURCE_INVALID');
  return {contextCatalogSource: source(), sqlConnectionFactory: filename => WorkerConnection.open(filename, {libraryPath})};
}
