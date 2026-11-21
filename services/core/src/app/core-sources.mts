// Original Core startup source composition; independent packages supply finite domain bindings.
import type {AppStoreSources} from '../storage/index.mts';
import {source} from './context-catalog.mts';
import {WorkerConnection} from '../storage/native-sqlite/worker-connection.mts';
import {sqliteLibraryResource} from './sqlite-library-resource.mts';
import {MIGRATIONS} from '../storage/migrations.mts';
import {staticSqlErrorMessages} from '../storage/sql-error-messages.mts';
const errorMessages = staticSqlErrorMessages(MIGRATIONS.map(migration => migration.sql));
export function sources(): AppStoreSources {
  const libraryPath = sqliteLibraryResource(process.platform, process.env.RESEARCH_ASSISTANT_SQLITE_LIBRARY);
  return {contextCatalogSource: source(), sqlConnectionFactory: (filename, options) => WorkerConnection.open(filename, {libraryPath, errorMessages, ...(options?.extentAccount === undefined ? {} : {extentAccount: options.extentAccount})})};
}
