import {mkdirSync, mkdtempSync, rmSync} from 'node:fs';
import {join} from 'node:path';
import type {TestContext} from 'node:test';
import {fileURLToPath} from 'node:url';

const lifetimes = new WeakMap<TestContext, AsyncDisposableStack>();

/** Rust fixture fields drop before their temporary root and fallback SQL hook. */
export function cleanup(t: TestContext, dispose: () => unknown | Promise<unknown>): void {
  let lifetime = lifetimes.get(t);
  if (lifetime === undefined) {
    lifetime = new AsyncDisposableStack();
    lifetimes.set(t, lifetime);
    const owned = lifetime;
    t.after(() => owned.disposeAsync());
  }
  lifetime.defer(async () => {await dispose();});
}

export function temporary(t: TestContext): string {
  const base = fileURLToPath(new URL('../../../../../../.tmp/', import.meta.url));
  mkdirSync(base, {recursive: true});
  const directory = mkdtempSync(join(base, 'original-agent-transport-'));
  cleanup(t, () => rmSync(directory, {recursive: true, force: true}));
  return directory;
}
