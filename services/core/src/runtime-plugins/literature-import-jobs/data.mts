// Original literature_import_jobs/data.rs; caller's existing snapshot and exact row codecs.
import type {ImportJobRowsV1, ImportJobsProjectionInputV1} from '@research-assistant/workbench-backend-sdk/import-jobs';
import type {Connection} from '../../storage/connection.mts';
import type {ImportJobsResources} from './resources.mts';
import {ImportJobsProgress} from './failure.mts';
export async function job(db: Connection, resources: ImportJobsResources, id: string, progress: ImportJobsProgress): Promise<ImportJobRowsV1> {
  let header; try {header = await resources.read(db, 'header', [{kind: 'text', value: id}], 'firstOptional', ['String', 'String', 'String', 'Usize', 'Usize', 'Bool', 'String', 'String']);} catch (cause) {throw progress.data(cause);}
  let results = null;
  if (header.rows.length !== 0) {try {results = await resources.read(db, 'results', [{kind: 'text', value: id}], 'all', ['String', 'String', 'String', 'OptionalString', 'OptionalString']);} catch (cause) {throw progress.data(cause);}}
  return {header, results};
}
export async function list(db: Connection, resources: ImportJobsResources, progress: ImportJobsProgress): Promise<ImportJobsProjectionInputV1> {
  let ids; try {ids = await resources.read(db, 'list-ids', [], 'all', ['String']);} catch (cause) {throw progress.data(cause);}
  const expectedIds = ids.rows.map(row => {if (row[0]?.kind !== 'text') throw progress.mismatch(); return row[0].value;});
  const rows: ImportJobRowsV1[] = [];
  for (const id of expectedIds) {const captured = await job(db, resources, id, progress); rows.push(captured); if (captured.header.rows.length === 0) break;}
  return {kind: 'jobs', expectedIds, rows};
}
