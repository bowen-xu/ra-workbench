import {OriginalNativePreviewService} from './service-original-node.mts';
/** Original transport.rs cfg(test) fields, initialize values and the two exact hook bodies. */
import assert from'node:assert/strict';import type{ProcessError}from'../../../../src/agent/process.mts';import type{NativeHost}from'../../../../src/runtime-plugins/native/transport.mts';import type{NativePreviewService}from'../../../../src/runtime-plugins/native/index.mts';import{waitOwned}from'../../../../src/runtime-plugins/native/owned-task.mts';
export interface CleanupPause{entered:PromiseWithResolvers<void>;release:PromiseWithResolvers<void>;}
declare module '../../../../src/runtime-plugins/native/transport.mts'{interface NativeHost{initialTerminationError:ProcessError|null;cleanupPause:CleanupPause|null;}}
export function initializeTestHooks(host:NativeHost):void{host.initialTerminationError=null;host.cleanupPause=null;}
/** Must be consumed at the original terminate_failed point, not after a signal. */
export function terminateFailed(host:NativeHost):void{if(host.initialTerminationError!==null){const cause=host.initialTerminationError;host.initialTerminationError=null;throw cause;}host.process.terminate();}
/** Original pause is after actual drain, unlink and exit identity capture. */
export async function cleanupPauseAfterSettlement(host:NativeHost,signal?:AbortSignal):Promise<void>{const pause=host.cleanupPause;if(pause!==null){pause.entered.resolve();await waitOwned(pause.release.promise,signal);}}
/** Original service cfg(test) method: real process termination followed by both pipe EOFs. */
export async function terminateActiveHostForTest(service:NativePreviewService):Promise<string>{assert.ok(service instanceof OriginalNativePreviewService);return service.terminateActiveHostForTest();}
