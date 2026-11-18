/** Original tests/creation.rs create/assert_absent helpers. */
import assert from 'node:assert/strict';
import {createProject} from '../../../../src/runtime-plugins/writing-projects/creation.mts';
import type {Manuscript} from '@research-assistant/workbench-backend-sdk/writing-project';
import {Fixture, join, withDb, count, exists, sql} from './foundation-original-fixture.mts';
export function create(fixture: Fixture, id: string, project: string | null, title: string): Promise<Manuscript> {return createProject(fixture.database, join(fixture.directory, 'manuscripts'), fixture.service, fixture.catalog, fixture.key, {projectId: project, title, rootPath: 'sections/main.tex'}, id);}
export async function assertAbsent(fixture: Fixture, id: string): Promise<void> {assert.equal(await withDb(fixture, db => count(db, sql('creation', 0), [id])), 0n); assert.equal(await exists(join(fixture.directory, 'manuscripts', id, 'source')), false);}
