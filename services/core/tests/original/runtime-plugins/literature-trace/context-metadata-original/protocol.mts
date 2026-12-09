/** Retained original actual_package/protocol.rs helpers for paper-context and context-metadata. */
import assert from 'node:assert/strict';
import type {CatalogInput, CatalogOutput} from '@research-assistant/workbench-backend-sdk/catalog';
import {encodePayload, decodePayload} from '@research-assistant/workbench-backend-sdk/paper-context-wire';
import * as Context from '@research-assistant/workbench-backend-sdk/paper-context';
import * as Preparation from '@research-assistant/workbench-backend-sdk/paper-context-prepare';
import * as Metadata from '@research-assistant/workbench-backend-sdk/context-metadata';
import {catalogOracle} from '../../native/package-original-fixture.mts';
import {actualPackage} from './actual-package-fixture.mts';

export async function catalog(input: CatalogInput): Promise<CatalogOutput> {const [owner, key] = await actualPackage(); try {return await catalogOracle(owner, key, input);} finally {await owner[Symbol.asyncDispose]();}}
export async function buildContext(input: Context.PaperContextBuildInputV1): Promise<Context.PreparedPaperContextV1> {const output = await catalog({kind: 'preparePaperContext', input: {operation: 'build', cborBase64: encodePayload(input, Context.PaperContextBuildInputV1Serde)}}); assert.equal(output.kind, 'paperContext'); if (output.kind !== 'paperContext') assert.fail('paper context operation'); const decision = output.outcome.decision; assert.equal(decision.status, 'built'); if (decision.status !== 'built') assert.fail('built context'); return decodePayload(decision.preparedCborBase64, Context.PreparedPaperContextV1Serde);}
export async function metadata(input: Metadata.ContextMetadataInputV1): Promise<string> {const output = await catalog({kind: 'projectContextMetadata', input: {cborBase64: encodePayload(input, Metadata.ContextMetadataInputV1Serde)}}); assert.equal(output.kind, 'contextMetadata'); if (output.kind !== 'contextMetadata') assert.fail('metadata operation'); const decision = output.outcome.decision; if (decision.status === 'projected') return decision.bodyJson; throw decision.reason;}
export async function contextPrepare(input: Preparation.PaperPreparationInputV1): Promise<Preparation.PaperPreparationDecisionV1> {const output = await catalog({kind: 'preparePaperContext', input: {operation: 'prepare', cborBase64: encodePayload(input, Preparation.PaperPreparationInputV1Serde)}}); assert.equal(output.kind, 'paperContext'); if (output.kind !== 'paperContext') assert.fail('context preparation operation'); const decision = output.outcome.decision; assert.equal(decision.status, 'prepared'); if (decision.status !== 'prepared') assert.fail('context preparation result'); return decodePayload(decision.decisionCborBase64, Preparation.PaperPreparationDecisionV1Serde);}
