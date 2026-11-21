import {testRepositoryRoot} from '../../../../../src/runtime/test-repository.mts';
/** Original wait_policy_fixtures.rs complete install_knowledge_sql and recorded knowledge decision helper. */
import assert from 'node:assert/strict';import {copyFile,writeFile,readFile} from 'node:fs/promises';import {join} from 'node:path';import {ownedValueEqual} from '@research-assistant/agent-core/primitives';import {encodeJsonValue,decodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';import {KnowledgeValidationInputV1Serde,KnowledgeValidationDecisionV1Serde,type KnowledgeValidationInputV1} from '@research-assistant/workbench-backend-sdk/knowledge-promotion';import {object,array,requiredValue as must} from '../../../serde-value.mts';import {KNOWLEDGE_SQL} from './wait-policy-fixtures-sql.mts';export {KNOWLEDGE_SQL};
const FILES=[
  "concepts-search.v1.sql",
  "concepts-name-active.v1.sql",
  "concepts-merged.v1.sql",
  "concepts-current-revision.v1.sql",
  "concepts-alias-update.v1.sql",
  "concepts-preferred-upsert.v1.sql",
  "concepts-update.v1.sql",
  "nal-bootstrap-term-read.v1.sql",
  "nal-bootstrap-term-lookup.v1.sql",
  "nal-bootstrap-term-insert.v1.sql",
  "nal-bootstrap-concept-main.v1.sql",
  "nal-bootstrap-concept-terms.v1.sql",
  "nal-bootstrap-concept-insert.v1.sql",
  "nal-bootstrap-concept-preferred-insert.v1.sql",
  "nal-bootstrap-concept-name-available.v1.sql",
  "nal-bootstrap-research-revision-insert.v1.sql",
  "nal-bootstrap-representation-lookup.v1.sql",
  "nal-bootstrap-semantic-old-jobs-cancel.v1.sql",
  "nal-bootstrap-semantic-old-records-tombstone.v1.sql",
  "nal-bootstrap-representation-insert.v1.sql",
  "nal-bootstrap-embedding-space-insert.v1.sql",
  "nal-bootstrap-generation-active.v1.sql",
  "nal-bootstrap-generation-next.v1.sql",
  "nal-bootstrap-generation-insert.v1.sql",
  "nal-bootstrap-embedding-job-lookup.v1.sql",
  "nal-bootstrap-embedding-record-insert.v1.sql",
  "nal-bootstrap-embedding-job-insert.v1.sql",
  "duplicate-merge-legacy-preferred-term-id.v1.sql",
  "duplicate-merge-legacy-render-concept.v1.sql",
  "duplicate-merge-semantic-space-policy.v1.sql",
  "duplicate-merge-semantic-generation-path.v1.sql",
  "duplicate-merge-semantic-record-row-id.v1.sql",
  "duplicate-merge-semantic-job-idempotency.v1.sql"
];
export async function installKnowledgeSql(directory:string){for(const file of FILES)await copyFile(join(testRepositoryRoot(),'tests/fixtures/native-resources-v1/literature',file),join(directory,'data',file));for(const[name,sql]of KNOWLEDGE_SQL)await writeFile(join(directory,'data',name),sql);}
const recordedResponses=object(decodeJsonValue(await readFile(join(testRepositoryRoot(),'tests/fixtures/knowledge-responses-v1/decisions.json'))));
export function knowledge(group:string,input:KnowledgeValidationInputV1){const observed=object(decodeJsonValue(KnowledgeValidationInputV1Serde.encode(input)));for(const field of ['snapshotSha256','subjectSha256','objectSha256','currentSha256','conceptIdentitySha256'])delete observed[field];const rows=array(recordedResponses[group]),response=rows.find(row=>ownedValueEqual(object(row).input,observed));assert.ok(response,'unrecorded controlled-wait input in '+group);return KnowledgeValidationDecisionV1Serde.decode(encodeJsonValue(must(object(response).decision)));}
