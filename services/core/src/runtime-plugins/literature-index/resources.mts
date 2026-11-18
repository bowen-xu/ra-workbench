// Original fixed IndexSql set and exact package resource hashes.
import type{RuntimePluginCatalog,RuntimePluginPackage}from'../index.mts';
import{loadText}from'../data.mts';
export const IndexSql = {
  "SemanticSpace": "SemanticSpace",
  "GenerationPath": "GenerationPath",
  "RowIdentity": "RowIdentity",
  "RepositoryLoadJob1": "RepositoryLoadJob1",
  "RepositoryQueueRetry1": "RepositoryQueueRetry1",
  "RepositoryQueueRetry2": "RepositoryQueueRetry2",
  "RepositoryQueueRetry3": "RepositoryQueueRetry3",
  "RepositoryQueueRetry4": "RepositoryQueueRetry4",
  "RepositoryGetJobSummary1": "RepositoryGetJobSummary1",
  "RepositoryGetStatus1": "RepositoryGetStatus1",
  "RepositoryGetStatus2": "RepositoryGetStatus2",
  "RepositoryMarkRunning1": "RepositoryMarkRunning1",
  "RepositoryMarkRunning2": "RepositoryMarkRunning2",
  "RepositoryMarkReady1": "RepositoryMarkReady1",
  "RepositoryMarkReady2": "RepositoryMarkReady2",
  "RepositoryMarkReady3": "RepositoryMarkReady3",
  "RepositoryMarkReady4": "RepositoryMarkReady4",
  "RepositoryMarkReady5": "RepositoryMarkReady5",
  "RepositoryMarkReady6": "RepositoryMarkReady6",
  "RepositoryMarkInterrupted1": "RepositoryMarkInterrupted1",
  "RepositoryMarkFailed1": "RepositoryMarkFailed1",
  "RepositoryMarkFailed2": "RepositoryMarkFailed2",
  "RepositoryMarkCanceled1": "RepositoryMarkCanceled1",
  "RepositoryMarkCanceled2": "RepositoryMarkCanceled2",
  "RepositoryLatestJob1": "RepositoryLatestJob1",
  "GenerationRepositoryEnsureCurrentGeneration1": "GenerationRepositoryEnsureCurrentGeneration1",
  "GenerationRepositoryEnsureCurrentGeneration2": "GenerationRepositoryEnsureCurrentGeneration2",
  "GenerationRepositoryEnsureCurrentGeneration3": "GenerationRepositoryEnsureCurrentGeneration3",
  "GenerationRepositoryQueueRepresentation1": "GenerationRepositoryQueueRepresentation1",
  "GenerationRepositoryQueueRepresentation2": "GenerationRepositoryQueueRepresentation2",
  "GenerationRepositoryQueueRepresentation3": "GenerationRepositoryQueueRepresentation3",
  "GenerationRepositoryQueueCurrentConceptBackfill1": "GenerationRepositoryQueueCurrentConceptBackfill1",
  "GenerationRepositoryCreateRebuildGeneration1": "GenerationRepositoryCreateRebuildGeneration1",
  "GenerationRepositoryCreateRebuildGeneration2": "GenerationRepositoryCreateRebuildGeneration2",
  "GenerationRepositoryCreateRebuildGeneration3": "GenerationRepositoryCreateRebuildGeneration3",
  "GenerationRepositoryCreateRebuildGeneration4": "GenerationRepositoryCreateRebuildGeneration4",
  "GenerationRepositoryLatestConceptRepresentations1": "GenerationRepositoryLatestConceptRepresentations1",
  "GenerationRepositoryActivateEmptyGeneration1": "GenerationRepositoryActivateEmptyGeneration1",
  "GenerationRepositoryActivateEmptyGeneration2": "GenerationRepositoryActivateEmptyGeneration2",
  "GenerationRepositoryGenerationSummary1": "GenerationRepositoryGenerationSummary1",
  "GenerationRepositoryActiveGeneration1": "GenerationRepositoryActiveGeneration1",
  "ReconciliationRepositoryBeginRun1": "ReconciliationRepositoryBeginRun1",
  "ReconciliationRepositoryLoadGenerations1": "ReconciliationRepositoryLoadGenerations1",
  "ReconciliationRepositoryMarkStaleAndQueue1": "ReconciliationRepositoryMarkStaleAndQueue1",
  "ReconciliationRepositoryFinishRun1": "ReconciliationRepositoryFinishRun1",
  "ReconciliationRepositoryLoadRecords1": "ReconciliationRepositoryLoadRecords1",
  "ReconciliationRepositoryGetSummary1": "ReconciliationRepositoryGetSummary1"
} as const;
export type IndexSql=typeof IndexSql[keyof typeof IndexSql];
const SPECS = [
  {
    "key": "SemanticSpace",
    "path": "data/duplicate-merge-semantic-space-policy.v1.sql",
    "sha256": "a7dfb370993be275ca9f64b84010001256dce5baa7388aa60a6d3eb103f4893c"
  },
  {
    "key": "GenerationPath",
    "path": "data/duplicate-merge-semantic-generation-path.v1.sql",
    "sha256": "e92212c0e92808ec254cd09e4b50efee704e039582069d154b7fc7f687fe6264"
  },
  {
    "key": "RowIdentity",
    "path": "data/duplicate-merge-semantic-record-row-id.v1.sql",
    "sha256": "c5df48929563a4a7d8e8e0e4382609acfd10a52531ffbdfea8dd9c6a3466baa9"
  },
  {
    "key": "RepositoryLoadJob1",
    "path": "data/semantic-index-repository-load-job-1.v1.sql",
    "sha256": "7e10ec0c696fb23a1a3ae3e974c4394e7860659c2ecfc2e75ab23ebf8a28457d"
  },
  {
    "key": "RepositoryQueueRetry1",
    "path": "data/semantic-index-repository-queue-retry-1.v1.sql",
    "sha256": "a67f6fc273411c7bd9e0dacb2a4fd291e416f044df5ae9fc3fd2886162cf482a"
  },
  {
    "key": "RepositoryQueueRetry2",
    "path": "data/semantic-index-repository-queue-retry-2.v1.sql",
    "sha256": "078f8f6bbb6e577d53633a5ad9b50bbef741d94ba577c5b14a9015b6cef51292"
  },
  {
    "key": "RepositoryQueueRetry3",
    "path": "data/semantic-index-repository-queue-retry-3.v1.sql",
    "sha256": "f0fb02164a8cbb703e78068bda5f4d506919f2d05b18046a0a6ebd71e7db317c"
  },
  {
    "key": "RepositoryQueueRetry4",
    "path": "data/semantic-index-repository-queue-retry-4.v1.sql",
    "sha256": "0d34c90666e38760c5ba780110685d1ba351b3640ccf9b5c43603d9c46743aad"
  },
  {
    "key": "RepositoryGetJobSummary1",
    "path": "data/semantic-index-repository-get-job-summary-1.v1.sql",
    "sha256": "1d842d9a673c133264f6e54eef74805feeef4a2833b10cdff602943ae4675e1a"
  },
  {
    "key": "RepositoryGetStatus1",
    "path": "data/semantic-index-repository-get-status-1.v1.sql",
    "sha256": "bf3b56fead344ab7038fcbe9db1b5afb080859862246315aa3246ba2783d4453"
  },
  {
    "key": "RepositoryGetStatus2",
    "path": "data/semantic-index-repository-get-status-2.v1.sql",
    "sha256": "6c496fefa30da4ff80fce7fe858a9165751190590bb842670f434b3c8ed64bb1"
  },
  {
    "key": "RepositoryMarkRunning1",
    "path": "data/semantic-index-repository-mark-running-1.v1.sql",
    "sha256": "4a336138bf5d88b8df650d3a4b648b1a257bd1d558cba3ed4597f32a9a175ad6"
  },
  {
    "key": "RepositoryMarkRunning2",
    "path": "data/semantic-index-repository-mark-running-2.v1.sql",
    "sha256": "80f3a21879288e67cb7885b2c7be233215ebcb960fb00d2ba40d41e2693631d8"
  },
  {
    "key": "RepositoryMarkReady1",
    "path": "data/semantic-index-repository-mark-ready-1.v1.sql",
    "sha256": "6a9654c8ec885eb132e5bda114cf378dbc9fff3f89f66209373107c0b843dc70"
  },
  {
    "key": "RepositoryMarkReady2",
    "path": "data/semantic-index-repository-mark-ready-2.v1.sql",
    "sha256": "f6eef2dd928e261ceaeb78393f7da61b9d963ab630a3bd250428444e59a5454a"
  },
  {
    "key": "RepositoryMarkReady3",
    "path": "data/semantic-index-repository-mark-ready-3.v1.sql",
    "sha256": "ffb63915af4580fbca7f3c52652188645a41d55f183a3a59d55bf6b0fa9b706b"
  },
  {
    "key": "RepositoryMarkReady4",
    "path": "data/semantic-index-repository-mark-ready-4.v1.sql",
    "sha256": "9a62d4a0e8c4a25e21ef18d468e20ffa4e6b4ab5519376e4873c99a554017eca"
  },
  {
    "key": "RepositoryMarkReady5",
    "path": "data/semantic-index-repository-mark-ready-5.v1.sql",
    "sha256": "7cf4130bd3658d1d2d677486bff6a46f53fffa2cbe4735856bc7a748bb8d8fc0"
  },
  {
    "key": "RepositoryMarkReady6",
    "path": "data/semantic-index-repository-mark-ready-6.v1.sql",
    "sha256": "2d403b5cf1a656baa96df5ccbb07b956f9405ef2d25875866ab2d9e09435966d"
  },
  {
    "key": "RepositoryMarkInterrupted1",
    "path": "data/semantic-index-repository-mark-interrupted-1.v1.sql",
    "sha256": "0b498667d2118b26220c585f85a3ef539ed1f768868733ef2cf0f56a318b48f7"
  },
  {
    "key": "RepositoryMarkFailed1",
    "path": "data/semantic-index-repository-mark-failed-1.v1.sql",
    "sha256": "ebd1238d0ef6fd18781cef5f6945883f3f68e898c82b5a82dd437f7c44be5267"
  },
  {
    "key": "RepositoryMarkFailed2",
    "path": "data/semantic-index-repository-mark-failed-2.v1.sql",
    "sha256": "3ce327bad0609ae2cbcd4e3c320274ba39e03941c26b278ecd73b97aea301f42"
  },
  {
    "key": "RepositoryMarkCanceled1",
    "path": "data/semantic-index-repository-mark-canceled-1.v1.sql",
    "sha256": "bd72cad55f3b3afe2b57163cedc420813e6e065e97b4cc1d70248c16ded55eaa"
  },
  {
    "key": "RepositoryMarkCanceled2",
    "path": "data/semantic-index-repository-mark-canceled-2.v1.sql",
    "sha256": "0968806ad14f851bcbb1eac8ce49f66a3ba9949b03808e3706727b85a23553d4"
  },
  {
    "key": "RepositoryLatestJob1",
    "path": "data/semantic-index-repository-latest-job-1.v1.sql",
    "sha256": "19a54531e5f3fd86ef1dd0c48c7216fd0c050d5ebe3321d2f808696251221501"
  },
  {
    "key": "GenerationRepositoryEnsureCurrentGeneration1",
    "path": "data/nal-bootstrap-embedding-space-insert.v1.sql",
    "sha256": "4c94a66d503566894950557091f6342f7b855c7d127b2cfcab766fe14a379f54"
  },
  {
    "key": "GenerationRepositoryEnsureCurrentGeneration2",
    "path": "data/nal-bootstrap-generation-next.v1.sql",
    "sha256": "7e1f95f1ff7cecff37a9674ecac77d1f26d3a5051eb5cfe10c4c0714257727c7"
  },
  {
    "key": "GenerationRepositoryEnsureCurrentGeneration3",
    "path": "data/nal-bootstrap-generation-insert.v1.sql",
    "sha256": "5348a07f21d088a56e3585c291667b0f287595fbba9314c7a893ed196d839cad"
  },
  {
    "key": "GenerationRepositoryQueueRepresentation1",
    "path": "data/nal-bootstrap-embedding-job-lookup.v1.sql",
    "sha256": "f9379c78e630242f8aa08dc94a19bee88ad002419b0c51d7e1b5ad294e822df1"
  },
  {
    "key": "GenerationRepositoryQueueRepresentation2",
    "path": "data/nal-bootstrap-embedding-record-insert.v1.sql",
    "sha256": "e4f854390c56f2e176b79f93277ca50f5c267f0b74efd79ea47c04ddc884e2c7"
  },
  {
    "key": "GenerationRepositoryQueueRepresentation3",
    "path": "data/nal-bootstrap-embedding-job-insert.v1.sql",
    "sha256": "1c313e2e6ef2f497ddbfb7b666dd3719032fb01f8e9b37ee1f2ae2c137bc2f56"
  },
  {
    "key": "GenerationRepositoryQueueCurrentConceptBackfill1",
    "path": "data/semantic-index-generation-repository-queue-current-concept-backfill-1.v1.sql",
    "sha256": "093b25f73ac4d059b5f05240a4ff79b9efcfd3d294164fa6462e549661472c8c"
  },
  {
    "key": "GenerationRepositoryCreateRebuildGeneration1",
    "path": "data/semantic-index-generation-repository-create-rebuild-generation-1.v1.sql",
    "sha256": "e6ede000abaa47485d5b9531bcf4cd1e0f897bf41752c874b8e9b1f9225c6c45"
  },
  {
    "key": "GenerationRepositoryCreateRebuildGeneration2",
    "path": "data/semantic-index-generation-repository-create-rebuild-generation-2.v1.sql",
    "sha256": "887a76729c36b920783201714a980c6c417b9bfa3184b00b93104c150ccf2c7e"
  },
  {
    "key": "GenerationRepositoryCreateRebuildGeneration3",
    "path": "data/nal-bootstrap-generation-next.v1.sql",
    "sha256": "7e1f95f1ff7cecff37a9674ecac77d1f26d3a5051eb5cfe10c4c0714257727c7"
  },
  {
    "key": "GenerationRepositoryCreateRebuildGeneration4",
    "path": "data/semantic-index-generation-repository-create-rebuild-generation-4.v1.sql",
    "sha256": "0be0b08022b226284ec639415add78c72878cee7cb1f8766afe39921cbbc4eaa"
  },
  {
    "key": "GenerationRepositoryLatestConceptRepresentations1",
    "path": "data/semantic-index-generation-repository-latest-concept-representations-1.v1.sql",
    "sha256": "79b00facd5cb9b73dd9e679d6ba365f2fb972a3007d3e841727c832f1beb9e7b"
  },
  {
    "key": "GenerationRepositoryActivateEmptyGeneration1",
    "path": "data/semantic-index-generation-repository-activate-empty-generation-1.v1.sql",
    "sha256": "19b0d9d00fe3884d7697e410633c22be189cd2aa2959d1fc7c57dc7da0e9e413"
  },
  {
    "key": "GenerationRepositoryActivateEmptyGeneration2",
    "path": "data/semantic-index-generation-repository-activate-empty-generation-2.v1.sql",
    "sha256": "58560f9dabfc23c8704463d376928d642666f7b41b4c5ebbed7ef5961d387981"
  },
  {
    "key": "GenerationRepositoryGenerationSummary1",
    "path": "data/semantic-index-generation-repository-generation-summary-1.v1.sql",
    "sha256": "9fbf34cd3f2fcd86513d19f885d647eef24115bc485bf69f6db55607c37ada39"
  },
  {
    "key": "GenerationRepositoryActiveGeneration1",
    "path": "data/nal-bootstrap-generation-active.v1.sql",
    "sha256": "7289b0ec297832312e6a4be6e0ac1e189911e431498965fd543dd92a1050fb7a"
  },
  {
    "key": "ReconciliationRepositoryBeginRun1",
    "path": "data/semantic-index-reconciliation-repository-begin-run-1.v1.sql",
    "sha256": "69de04198562312f5f25e8e04f99a89a555026f3c8519e8d11cd9f53e00fac80"
  },
  {
    "key": "ReconciliationRepositoryLoadGenerations1",
    "path": "data/semantic-index-reconciliation-repository-load-generations-1.v1.sql",
    "sha256": "438bcc25e1d2dbd366d8736d241c7844218e06cf964c8d168b776ae3486e8116"
  },
  {
    "key": "ReconciliationRepositoryMarkStaleAndQueue1",
    "path": "data/semantic-index-reconciliation-repository-mark-stale-and-queue-1.v1.sql",
    "sha256": "188d1ec429156e30126e99fe75318ede4bbb797803d1a857a847d27a4399ec27"
  },
  {
    "key": "ReconciliationRepositoryFinishRun1",
    "path": "data/semantic-index-reconciliation-repository-finish-run-1.v1.sql",
    "sha256": "bcb90aa925cccdf7287da620faa14925b62bade3980dee421582433b36c96cf5"
  },
  {
    "key": "ReconciliationRepositoryLoadRecords1",
    "path": "data/semantic-index-reconciliation-repository-load-records-1.v1.sql",
    "sha256": "28e77b1e1c3dae72b1e38058fb35cf3cefd792e161a70e57685de4ccd777bba3"
  },
  {
    "key": "ReconciliationRepositoryGetSummary1",
    "path": "data/semantic-index-reconciliation-repository-get-summary-1.v1.sql",
    "sha256": "4721505c955dee6690a1063d0f36372bdee54d0223844f809661ef28c9203b63"
  }
] as const;
export class IndexResources{private constructor(private readonly resources:ReadonlyMap<IndexSql,string>){}static async load(catalog:RuntimePluginCatalog,package_:RuntimePluginPackage){const resources=new Map<IndexSql,string>();for(const spec of SPECS)resources.set(spec.key,await loadText(catalog,package_,'literature_library',spec.path,spec.sha256));return new IndexResources(resources);}sql(key:IndexSql){const value=this.resources.get(key);if(value===undefined)throw new Error('all finite index resources loaded together');return value;}}
