import {makeCommand, openFixture} from './journal-fixture.mts';

const [directory, phase] = process.argv.slice(2);
if (!directory || !phase) throw new Error('synthetic crash arguments required');

function pause(): Promise<never> {
  process.stdout.write('CRASH_BOUNDARY\n');
  return new Promise<never>(() => {setInterval(() => undefined, 1000);});
}

const fixture = await openFixture(directory, {log: {fault: async current => {
  if (phase === current) await pause();
}}, bootstrapHook: async current => {if (phase === current) await pause();}});

fixture.projector.fault = async current => {if (phase === current) await pause();};
const immediate = phase.includes('Projection');
const count = phase === 'accepted' || phase === 'device' ? 64 : 1;
for (let index = 1; index <= count; index++) {
  const command = {...makeCommand(index, `fragment-${index}\u0000合成🙂`),
    operationId: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`};
  await fixture.owner.write(command, {mode: immediate ? 'immediate' : 'automatic',
    durability: phase === 'device' ? 'device' : 'process'});
}
if (phase.includes('Compact')) await fixture.owner.maintain();
if (phase.includes('Sync')) await fixture.owner.sync();
await pause();
