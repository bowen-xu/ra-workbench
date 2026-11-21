/** Original package-test StagedHost Drop, where no process takes ownership. */
import type {TestContext} from 'node:test';
import {stage, stageFor, type StagedHost} from '../../../../src/runtime-plugins/native/package.mts';

function retainUntilTestEnds(t: TestContext, staged: StagedHost): StagedHost {
  // These package tests inspect staged bytes without launching a host. Rust
  // dropped all three owners at scope exit; Node requires explicit async drain.
  t.after(async () => {
    try {await staged.inputDirectory?.[Symbol.asyncDispose]();}
    finally {
      try {await staged.directory[Symbol.asyncDispose]();}
      finally {await staged.session[Symbol.asyncDispose]();}
    }
  });
  return staged;
}

export async function stagePackage(t: TestContext, ...args: Parameters<typeof stage>): Promise<StagedHost> {
  return retainUntilTestEnds(t, await stage(...args));
}
export async function stagePackageFor(t: TestContext, ...args: Parameters<typeof stageFor>): Promise<StagedHost> {
  return retainUntilTestEnds(t, await stageFor(...args));
}
