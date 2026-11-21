import path from 'node:path';
// Original read-only public SQL fixtures; checks run from the Workbench root.
export function resourceDirectory():string{return path.resolve('tests/fixtures/native-resources-v1/literature');}
