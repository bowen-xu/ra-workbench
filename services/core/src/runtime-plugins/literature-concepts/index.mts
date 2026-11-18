// Original finite concept search/save owner. SQL/resource execution is internal to its fixed methods.
import type {Concept,ConceptRequestV1} from '@research-assistant/workbench-backend-sdk/concepts';
import type {Connection} from '../../storage/connection.mts';
import {semantic as acceptedSemantic} from './execute.mts';
import type {ConceptResources} from './resources.mts';
import {ConceptFailure} from './failure.mts';
export * as commands from './commands.mts';
export * as semantic from './semantic.mts';
export {apply,checkPreparation} from './execute.mts';
export {ConceptFailure,ConceptOutcome,type ConceptProblem} from './failure.mts';
export {ConceptResources} from './resources.mts';
export type {ConceptRequestV1 as ConceptRequest} from '@research-assistant/workbench-backend-sdk/concepts';
export type ConceptResult={kind:'concepts';concepts:Concept[]}|{kind:'concept';concept:Concept};
export async function registerAcceptedSemantic(tx:Connection,resources:ConceptResources,concept:Concept){try{await acceptedSemantic(tx,resources,concept);}catch(cause){if(cause instanceof ConceptFailure)cause.conceptId=concept.id;throw cause;}}
