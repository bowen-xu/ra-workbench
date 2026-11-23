import {isJsonObject} from '@research-assistant/agent-core/primitives';
// Original resource_tools/source_link.rs: public application addresses, no local paths/parse IDs.
import {parse, format} from '@research-assistant/agent-core/text-patch/address';
import {decodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import type {Resource} from '../sources.mts';
import type {Entry} from '../resource-tools.mts';
export function address(entry: Entry): string | null {return addressFor(entry.resource, entry.identity.anchor);}
export function addressFor(resource: Resource | null, anchor: string | null): string | null {
  if (resource?.kind === 'structuredObject' || resource?.kind === 'templateCatalog') {try {const value = anchor === null ? null : decodeJsonValue(Buffer.from(anchor)); return value!==null&&isJsonObject(value)&&typeof value.sourceUrl === 'string' ? value.sourceUrl : null;} catch {return null;}}
  if (resource === null) {try {const value = anchor === null ? null : decodeJsonValue(Buffer.from(anchor)); if (value===null||!isJsonObject(value)||typeof value.sourceUrl !== 'string') return null; return format(parse(value.sourceUrl));} catch {return null;}}
  let parts: string[]; switch (resource.kind) {case 'paper': parts = ['library', resource.resourceId, ...(resource.attachmentId === null ? [] : [resource.attachmentId])]; break; case 'manuscriptFile': parts = ['writings', resource.resourceId, ...resource.path.split('/')]; break; case 'note': case 'noteGroup': parts = ['notes', resource.resourceId]; break; case 'manuscript': parts = ['writings', resource.resourceId]; break; default: parts = ['library', resource.resourceId];} return format(parts);
}
