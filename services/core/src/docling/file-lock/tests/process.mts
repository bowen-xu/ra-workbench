import {FileLock} from '../../file-lock.mts';

const path = process.argv[2], mode = process.argv[3];
if (path === undefined || (mode !== 'shared' && mode !== 'exclusive') || process.send === undefined) throw new Error('invalid synthetic lock child');
process.send({stage: 'starting'});
const lock = await FileLock.acquire(path, mode);
process.send({stage: 'acquired'});
process.once('message', async message => {
  if (message !== 'release') throw new Error('invalid synthetic release');
  await lock.close();
  process.send?.({stage: 'released'});
  process.disconnect();
});
