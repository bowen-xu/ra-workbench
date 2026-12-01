import {spawnSync} from 'node:child_process';

const [action, target] = process.argv.slice(2);
const commands = {
  'dev:desktop': ['scripts/electron-development.mts'],
  'dev:preview': ['dev:web'],
  'bundle:dev': ['bundle:dev'],
  'bundle:release': ['bundle:release'],
  build: ['build:core'],
};
const key = action === 'dev' ? `dev:${target}` : action === 'bundle' ? `bundle:${target}` : action;
const command = commands[key];
if (!command) throw new Error(`Unknown Workbench command '${action}${target === undefined ? '' : ` ${target}`}'`);
const result = command[0].startsWith('scripts/')
  ? spawnSync(process.execPath, command, {stdio: 'inherit'})
  : spawnSync('pnpm', ['run', command[0]], {stdio: 'inherit'});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
