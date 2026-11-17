import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {copyFile, mkdir, readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const source = process.argv[2];
if (!source || path.extname(source) !== '.tgz') throw new Error('VALIDATION_SDK_ARCHIVE_REQUIRED');
const bytes = await readFile(source);
const metadata: unknown = JSON.parse(execFileSync('tar', ['-xOzf', source, 'package/package.json'], {encoding: 'utf8'}));
if (!metadata || typeof metadata !== 'object' || !('name' in metadata)
  || metadata.name !== '@research-assistant/note-query' || !('version' in metadata)
  || metadata.version !== '0.0.0-migration.2') throw new Error('VALIDATION_SDK_PACKAGE_MISMATCH');
const directory = path.join(root, '.dependencies/sdk');
await mkdir(directory, {recursive: true});
await copyFile(source, path.join(directory, 'note-query.tgz'));
await writeFile(path.join(directory, 'installation.json'), JSON.stringify({
  package: '@research-assistant/note-query', version: '0.0.0-migration.2',
  sha256: createHash('sha256').update(bytes).digest('hex'),
}, null, 2) + '\n');
