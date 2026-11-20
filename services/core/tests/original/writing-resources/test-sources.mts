// Original agent/writing_resources/test_sources.rs at Workbench c54f796, cfg(test) only.
// AppStore.forTestDatabase loads this file lazily; production has no fixture dependency.
import {readFileSync} from 'node:fs';
import {FileKindPolicyV1Serde,fileKindPolicyIsTextPath,type FileKindPolicyV1} from '@research-assistant/workbench-backend-sdk/writing-file';
import {sourceDirectory,type WritingResourceFile,type WritingResourceSource} from '../../../src/agent/writing-resources.mts';
import {allArrays} from '../../../src/storage/positional-sql.mts';
import type {Connection} from '../../../src/storage/connection.mts';
const fixture = (name: string) => new URL('../../../../../tests/fixtures/context-resources-v1/writing_projects/' + name, import.meta.url);
let policy: FileKindPolicyV1 | undefined;
function fileKinds(): FileKindPolicyV1 {
  return policy ??= FileKindPolicyV1Serde.decode(readFileSync(fixture('project-file-kinds.v1.json')));
}
export function source(): WritingResourceSource {
  return {sourceDirectory, isTextPath: path => fileKindPolicyIsTextPath(fileKinds(), path), listHostFiles, listTextPaths};
}
async function listHostFiles(connection: Connection, manuscript: string): Promise<readonly WritingResourceFile[]> {
  try {
    const statement = await connection.prepare(readFileSync(fixture('project-files.v1.sql'), 'utf8'));
    try {
      const rows = await allArrays(statement,[manuscript]);
      return rows.map(row => {
        const relativePath = row[1], kind = row[2], sha256 = row[4];
        if (typeof relativePath !== 'string' || typeof kind !== 'string' || typeof sha256 !== 'string') throw 'unavailable';
        return {relativePath, kind, sha256};
      });
    } finally {await statement.finalize();}
  } catch {throw 'unavailable';}
}
async function listTextPaths(connection: Connection, manuscript: string): Promise<readonly string[]> {
  try {
    const statement = await connection.prepare(readFileSync(fixture('project-context-text-paths.v1.sql'), 'utf8'));
    try {
      const rows = await allArrays(statement,[manuscript]);
      return rows.map(row => {const path = row[0]; if (typeof path !== 'string') throw 'unavailable'; return path;});
    } finally {await statement.finalize();}
  } catch {throw 'unavailable';}
}
