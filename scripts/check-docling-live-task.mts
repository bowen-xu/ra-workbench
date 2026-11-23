import {execFileSync} from 'node:child_process';
import {access} from 'node:fs/promises';
import {homedir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const modelDirectory = process.env.RESEARCH_ASSISTANT_DOCLING_TEST_MODEL_DIRECTORY
  ?? path.join(homedir(), '.research-assistant/services/docling-rs-v2/models/53423cab99efe16946e6bf692119646d49e191d1a6d08e35cdd325c8c563d6ca');
await access(path.join(modelDirectory, 'manifest.json'));
const binary = path.join(root, 'services/docling/src/main.mts');
execFileSync(process.execPath, ['--experimental-transform-types', '--test', '--test-concurrency=1',
  'services/docling/tests/original/live/task-progress.test.mts'], {
  cwd: root,
  stdio: 'inherit',
  env: {...process.env, RESEARCH_ASSISTANT_DOCLING_TEST_MODEL_DIRECTORY: modelDirectory,
    RESEARCH_ASSISTANT_DOCLING_TEST_BINARY: process.env.RESEARCH_ASSISTANT_DOCLING_TEST_BINARY ?? binary},
});
console.log(JSON.stringify({status: 'passed', contract: 'docling-task-progress-live', modelDirectory, binary}));
