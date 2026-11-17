// Original core/runtime_plugins/native/wire.rs, Workbench c54f796.
import * as writing from '@research-assistant/workbench-backend-sdk/protocol';
import * as literature from '@research-assistant/workbench-backend-sdk/literature-trace-protocol';
import * as projects from '@research-assistant/workbench-backend-sdk/writing-projects-protocol';
import type {CatalogOutput} from '@research-assistant/workbench-backend-sdk/catalog';
import type {Output as ProjectOutput} from '@research-assistant/workbench-backend-sdk/writing-project';
export type WireRequestValue = {readonly kind: 'writing'; readonly request: writing.Request} | {readonly kind: 'literature'; readonly request: literature.Request}
  | {readonly kind: 'projects'; readonly request: projects.Request};
export type WireResponse = {readonly kind: 'writing'; readonly body: writing.ResponseBody} | {readonly kind: 'literature'; readonly body: literature.ResponseBody}
  | {readonly kind: 'catalog'; readonly output: CatalogOutput} | {readonly kind: 'projectBody'; readonly body: projects.ResponseBody} | {readonly kind: 'projects'; readonly output: ProjectOutput};
export class WireFailure extends Error {
  private constructor(readonly code: string, message: string) {super(message); this.name = 'WireFailure';}
  static protocol(error: unknown): WireFailure {return new WireFailure('plugin_host_protocol_invalid', String(error));}
  static mismatch(error: unknown): WireFailure {return new WireFailure('plugin_host_response_mismatch', String(error));}
}
export class WireRequest {
  constructor(readonly value: WireRequestValue) {}
  encode(): Uint8Array {
    try {switch (this.value.kind) {case 'writing': return writing.encodeRequest(this.value.request); case 'literature': return literature.encodeRequest(this.value.request); case 'projects': return projects.encodeRequest(this.value.request);}}
    catch (cause) {throw WireFailure.protocol(cause);}
  }
  decodeResponse(bytes: Uint8Array): WireResponse {
    switch (this.value.kind) {
      case 'writing': {
        let response: writing.Response; try {response = writing.decodeResponse(bytes);} catch (cause) {throw WireFailure.protocol(cause);}
        try {writing.validateResponseForRequest(response, this.value.request);} catch (cause) {throw WireFailure.mismatch(cause);}
        return {kind: 'writing', body: response.body};
      }
      case 'literature': {
        let response: literature.Response; try {response = literature.decodeResponse(bytes);} catch (cause) {throw WireFailure.protocol(cause);}
        try {literature.validateResponseForRequest(response, this.value.request);} catch (cause) {throw WireFailure.mismatch(cause);}
        return {kind: 'literature', body: response.body};
      }
      case 'projects': {
        let response: projects.Response; try {response = projects.decodeResponse(bytes);} catch (cause) {throw WireFailure.protocol(cause);}
        try {projects.validateResponseForRequest(response, this.value.request);} catch (cause) {throw WireFailure.mismatch(cause);}
        return {kind: 'projectBody', body: response.body};
      }
    }
  }
}
