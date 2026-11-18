// Original metadata/execute/patch.rs. Prepared decisions select only the original fixed statements.
import type {DeferredMetadataPatchV1} from '@research-assistant/workbench-backend-sdk/metadata';
import type {DataValue} from '@research-assistant/workbench-backend-sdk/data';
import type {Connection} from '../../../storage/connection.mts';
import type {MetadataResources} from '../resources.mts';
import {StepFailure, write, text, year, uuid} from '../execute.mts';
export async function apply(tx: Connection, resources: MetadataResources, id: string, prepared: DeferredMetadataPatchV1): Promise<void> {
  if (prepared.status === 'rejected') throw new StepFailure('patch', {kind: 'domain', diagnostic: prepared.error}); const patch = prepared.patch; let scalar: readonly [string, DataValue] | null;
  switch (patch.fieldName) {
    case 'itemType': scalar = ['patch-item-type', text(patch.value)]; break; case 'title': scalar = ['patch-title', text(patch.value)]; break; case 'abstractText': scalar = ['patch-abstract-text', text(patch.value)]; break; case 'issuedYear': scalar = ['patch-issued-year', year(patch.value)]; break; case 'containerTitle': scalar = ['patch-container-title', text(patch.value)]; break; case 'conferenceName': scalar = ['patch-conference-name', text(patch.value)]; break; case 'proceedingsTitle': scalar = ['patch-proceedings-title', text(patch.value)]; break; case 'place': scalar = ['patch-place', text(patch.value)]; break; case 'volume': scalar = ['patch-volume', text(patch.value)]; break; case 'issue': scalar = ['patch-issue', text(patch.value)]; break; case 'pages': scalar = ['patch-pages', text(patch.value)]; break; case 'url': scalar = ['patch-url', text(patch.value)]; break; case 'language': scalar = ['patch-language', text(patch.value)]; break; case 'bibtexKey': scalar = ['patch-bibtex-key', text(patch.value)]; break; case 'doi': case 'creators': case 'tags': scalar = null; break;
  }
  if (scalar !== null) {await write(tx, resources, scalar[0], [text(id), scalar[1]]); return;}
  switch (patch.fieldName) {
    case 'creators': await write(tx, resources, 'creators-delete', [text(id)]); for (const [position, creator] of patch.value.entries()) {const creatorId = uuid(); await write(tx, resources, 'creator-insert', [creatorId, text(creator.familyName), text(creator.givenName), text(creator.literalName)]); const ordinal = BigInt(position); if (ordinal > 9223372036854775807n) throw new StepFailure('item-creator-insert', {kind: 'binding'}); await write(tx, resources, 'item-creator-insert', [text(id), creatorId, text(creator.role), {kind: 'integer', value: ordinal}]);} break;
    case 'doi': await write(tx, resources, 'doi-delete', [text(id)]); if (prepared.doi !== null) await write(tx, resources, 'doi-insert', [uuid(), text(id), text(prepared.doi.normalized), text(prepared.doi.display)]); break;
    case 'tags': await write(tx, resources, 'tags-delete', [text(id)]); for (const tag of patch.value) {await write(tx, resources, 'tag-insert', [uuid(), text(tag)]); await write(tx, resources, 'item-tag-insert', [text(id), text(tag)]);} break;
    default: throw new Error('scalar patches returned above');
  }
}
