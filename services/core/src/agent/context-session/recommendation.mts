// Original context_session/recommendation.rs: visible identities only; no title/body read or authority grant.
import type {Connection} from '../../storage/connection.mts';
import type {AppStore} from '../../storage/index.mts';
import type {WritingResourceSource} from '../writing-resources.mts';
import {Error} from './error.mts';
import type {Selection, Resource} from './sources.mts';
import {label} from './resource-grants.mts';
import {recommendNote} from './catalog.mts';
export async function resolve(db: Connection, candidate: Selection, writing: WritingResourceSource | null): Promise<Selection> {if (Buffer.byteLength(candidate.label) > 4096) throw new Error('InvalidInput'); const selected = candidate.resource; if (selected.kind === 'note') {await label(db, selected, writing); return recommendNote(db, candidate);} if (selected.kind !== 'paper' && selected.kind !== 'manuscriptFile' && selected.kind !== 'manuscript') throw new Error('InvalidInput'); await label(db, selected, writing); const resource: Resource = {kind: selected.kind === 'paper' ? 'paperGroup' : 'manuscript', resourceId: selected.resourceId, parts: [], groupAccess: 'readWrite', newMemberAccess: 'readWrite'}; return {label: await label(db, resource, writing), resource};}
export async function recommend(store: AppStore, candidate: Selection): Promise<Selection> {const guard = await store.connection(); try {return await resolve(guard.raw, candidate, store.writingResourceSource());} finally {await guard.close();}}
