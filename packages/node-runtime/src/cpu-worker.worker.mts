import {parentPort} from 'node:worker_threads';

if (parentPort === null) throw new Error('CPU worker requires a parent port');

type Task = {readonly kind: 'run'; readonly id: number; readonly module: string; readonly exportName: string; readonly input: unknown};
type Close = {readonly kind: 'close'};
const queue: Task[] = [];
let running = false;
let closing = false;

function errorValue(cause: unknown): {name: string; message: string; stack?: string} {
  return cause instanceof Error ? {name: cause.name, message: cause.message, ...(cause.stack === undefined ? {} : {stack: cause.stack})} : {name: 'Error', message: String(cause)};
}

async function execute(task: Task): Promise<void> {
  try {
    const module = await import(task.module), producer = module[task.exportName];
    if (typeof producer !== 'function') throw new TypeError(`CPU worker export ${task.exportName} is not callable`);
    const value = await producer(task.input);
    parentPort!.postMessage({kind: 'result', id: task.id, value});
  } catch (cause) {
    parentPort!.postMessage({kind: 'failure', id: task.id, error: errorValue(cause)});
  }
}

async function pump(): Promise<void> {
  if (running) return;
  running = true;
  try {while (queue.length !== 0) await execute(queue.shift()!);}
  finally {
    running = false;
    if (closing && queue.length === 0) parentPort!.close();
  }
}

parentPort.on('message', (value: Task | Close) => {
  if (value !== null && typeof value === 'object' && value.kind === 'run') {queue.push(value); void pump();}
  else if (value !== null && typeof value === 'object' && value.kind === 'close') {
    closing = true;
    if (!running && queue.length === 0) parentPort!.close();
  }
});
