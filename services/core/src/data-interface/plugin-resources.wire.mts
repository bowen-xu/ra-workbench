/** Original plugin_resources.rs Serialize boundary, Workbench c54f796; private SQL failures are skipped. */
import {defineSerde} from '@research-assistant/workbench-backend-sdk/serde';
import type {PluginDataError as OwnedPluginDataError} from './plugin-resources.mts';
export type PluginDataError = OwnedPluginDataError;
type PluginDataErrorPayload = Pick<OwnedPluginDataError,
  'code' | 'message' | 'packageKey' | 'resourceId' | 'resourceVersion' | 'phase' | 'safeCause' | 'sqliteCode' | 'sqliteExtendedCode'>;
export const PluginDataErrorSerde = defineSerde<PluginDataErrorPayload>({kind: 'struct', denyUnknown: false, fields: {
  code: {shape: {kind: 'string'}}, message: {shape: {kind: 'string'}},
  packageKey: {shape: {kind: 'string'}}, resourceId: {shape: {kind: 'string'}},
  resourceVersion: {shape: {kind: 'u32'}}, phase: {shape: {kind: 'string'}},
  safeCause: {shape: {kind: 'string'}},
  sqliteCode: {shape: {kind: 'option', item: {kind: 'string'}}, skipNone: true},
  sqliteExtendedCode: {shape: {kind: 'option', item: {kind: 'i32'}}, skipNone: true},
}});
