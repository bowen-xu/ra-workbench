/** Original core/runtime_plugins/native/transport.rs::process_id_for_test, c54f796. */
import type {NativeHost} from '../../../src/runtime-plugins/native/transport.mts';

export function processIdForTest(host: NativeHost): number {
  return host.process.processId();
}
