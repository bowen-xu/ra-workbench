// Original metadata/capture/inputs.rs; prepare the original owned DTOs from captured observations.
import type {CatalogItem} from '@research-assistant/workbench-backend-sdk/catalog';
import type {PreparedDoi} from '@research-assistant/workbench-backend-sdk/catalog-save';
import type {MetadataInputV1} from '@research-assistant/workbench-backend-sdk/metadata';
import {cleanDoi, normalizedDoi} from '../../../doi.mts';
import {binding, missing, optionalText, type MetadataCapture} from '../capture.mts';
export function prepare(captured: MetadataCapture, current: CatalogItem | null): MetadataInputV1 {
  const request = captured.request;
  switch (request.kind) {
    case 'update': return {kind: 'update', input: {itemId: request.itemId, patch: request.patch, doi: request.patch.fieldName === 'doi' ? doi(request.patch.value) : null}};
    case 'confirm': return {kind: 'confirm', input: {itemId: request.itemId, fieldNames: request.fieldNames}};
    case 'fullApply': {const candidate = captured.candidate, header = captured.header; if (candidate === null || header === null) throw binding(); return {kind: 'fullApply', input: {candidateId: request.candidateId, header, candidate, candidateNormalizedDoi: normalizedDoi(candidate.doi), draft: request.draft, doi: doi(request.draft.doi)}};}
    case 'fieldsApply': {const candidate = captured.candidate; if (candidate === null) throw binding(); if (current === null) throw missing(); if (captured.header === null) throw binding(); return {kind: 'fieldsApply', input: {candidateId: request.candidateId, header: captured.header, candidateDoi: doi(candidate.doi), candidate, currentNormalizedDoi: normalizedDoi(current.doi), current, decisions: request.decisions, candidateTrust: request.candidateTrust}};}
    case 'reject': return {kind: 'reject', input: {candidateId: request.candidateId, importResultId: optionalText(captured.headerRows?.rows[0]?.[0])}};
  }
}
function doi(value: string): PreparedDoi {const display = cleanDoi(value) ?? value.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, ''); return {normalized: normalizedDoi(display), display};}
