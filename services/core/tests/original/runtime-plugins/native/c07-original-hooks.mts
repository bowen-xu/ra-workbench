import {OriginalNativePreviewService} from './service-original-node.mts';
/** Original transport.rs cfg(test) fields, initialize values and the two exact hook bodies. */
import assert from'node:assert/strict';import type{ProcessError}from'../../../../src/agent/process.mts';import {NativeHost as CoreNativeHost} from '../../../../src/runtime-plugins/native/transport.mts';
import type {StagedHost} from '../../../../src/runtime-plugins/native/package.mts';
import {NativeProfile} from '../../../../src/runtime-plugins/native/profile.mts';
import type{NativePreviewService}from'../../../../src/runtime-plugins/native/index.mts';import{waitOwned}from'../../../../src/runtime-plugins/native/owned-task.mts';
export interface CleanupPause{entered:PromiseWithResolvers<void>;release:PromiseWithResolvers<void>;}
export class OriginalNativeHost extends CoreNativeHost {
  initialTerminationError: ProcessError | null = null;
  cleanupPause: CleanupPause | null = null;
  protected override terminateFailed(): void {terminateFailed(this);}
  protected override afterFailedSettlement = (signal?: AbortSignal): Promise<void> => cleanupPauseAfterSettlement(this, signal);
  drainForTest(strictProtocolTail: boolean): Promise<void> {return this.drain(strictProtocolTail);}
  static override spawn(staged: StagedHost, key: string): OriginalNativeHost {return this.spawnFor(staged, key, NativeProfile.WritingPreview);}
  static override spawnFor(staged: StagedHost, key: string, profile: NativeProfile): OriginalNativeHost {
    const host = super.spawnFor(staged, key, profile); assert.ok(host instanceof OriginalNativeHost); return host;
  }
}
export function initializeTestHooks(host:OriginalNativeHost):void{host.initialTerminationError=null;host.cleanupPause=null;}
/** Must be consumed at the original terminate_failed point, not after a signal. */
export function terminateFailed(host:OriginalNativeHost):void{if(host.initialTerminationError!==null){const cause=host.initialTerminationError;host.initialTerminationError=null;throw cause;}host.process.terminate();}
/** Original pause is after actual drain, unlink and exit identity capture. */
export async function cleanupPauseAfterSettlement(host:OriginalNativeHost,signal?:AbortSignal):Promise<void>{const pause=host.cleanupPause;if(pause!==null){pause.entered.resolve();await waitOwned(pause.release.promise,signal);}}
/** Original service cfg(test) method: real process termination followed by both pipe EOFs. */
export async function terminateActiveHostForTest(service:NativePreviewService):Promise<string>{assert.ok(service instanceof OriginalNativePreviewService);return service.terminateActiveHostForTest();}
