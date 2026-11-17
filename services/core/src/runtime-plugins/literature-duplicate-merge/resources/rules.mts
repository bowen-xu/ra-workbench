// Original fixed resource grants, mechanically transferred from literature_duplicate_merge/resources/rules.rs at c54f796.
import type {RuntimePluginCatalog,RuntimePluginPackage} from '../../index.mts';
import {AcceptedDataResource} from '../../data.mts';
const SPECS=[
  {
    "field": "legacyMembershipSeed",
    "path": "data/duplicate-merge-legacy-membership-seed.v1.sql",
    "id": "literature.duplicate-merge.legacy.membership-seed",
    "sha256": "db67a3598d31c881c5b2cc7e360f48dc3815db905d75653564b03fa34b52e37a",
    "access": "read",
    "parameters": [
      {
        "dataType": "integer",
        "nullable": false
      }
    ],
    "columns": [
      {
        "dataType": "text",
        "nullable": false
      },
      {
        "dataType": "text",
        "nullable": false
      }
    ]
  },
  {
    "field": "legacyTaggedSeed",
    "path": "data/duplicate-merge-legacy-tagged-seed.v1.sql",
    "id": "literature.duplicate-merge.legacy.tagged-seed",
    "sha256": "4cc58fa31cc7757271cac6ff055048407b52b4bd87f0114e017d3e28656306e2",
    "access": "read",
    "parameters": [
      {
        "dataType": "integer",
        "nullable": false
      }
    ],
    "columns": [
      {
        "dataType": "text",
        "nullable": false
      },
      {
        "dataType": "text",
        "nullable": false
      }
    ]
  },
  {
    "field": "legacyCollectionSeed",
    "path": "data/duplicate-merge-legacy-collection-seed.v1.sql",
    "id": "literature.duplicate-merge.legacy.collection-seed",
    "sha256": "fbf8532d0f2764c148e9c38ec4b1970c6076f1c29b17cfdb5bc4afbe5f56d34f",
    "access": "read",
    "parameters": [
      {
        "dataType": "text",
        "nullable": false
      },
      {
        "dataType": "text",
        "nullable": false
      }
    ],
    "columns": [
      {
        "dataType": "text",
        "nullable": false
      },
      {
        "dataType": "text",
        "nullable": false
      }
    ]
  },
  {
    "field": "legacyLinkedSeed",
    "path": "data/duplicate-merge-legacy-linked-seed.v1.sql",
    "id": "literature.duplicate-merge.legacy.linked-seed",
    "sha256": "9b31e03c470e112273afb9dc80246f4162185f728e80d43102aacda14fc20586",
    "access": "read",
    "parameters": [
      {
        "dataType": "integer",
        "nullable": false
      }
    ],
    "columns": [
      {
        "dataType": "text",
        "nullable": false
      },
      {
        "dataType": "text",
        "nullable": false
      }
    ]
  },
  {
    "field": "legacyTypeProbeRequired",
    "path": "data/duplicate-merge-legacy-type-probe-required.v1.sql",
    "id": "literature.duplicate-merge.legacy.type-probe-required",
    "sha256": "30e3946c2e09bf9694d6ef98dfb30ac5cfa9e1b986c0946760aba84249cacf80",
    "access": "read",
    "parameters": [
      {
        "dataType": "text",
        "nullable": false
      }
    ],
    "columns": [
      {
        "dataType": "integer",
        "nullable": false
      }
    ]
  },
  {
    "field": "legacyTypeSeed",
    "path": "data/duplicate-merge-legacy-type-seed.v1.sql",
    "id": "literature.duplicate-merge.legacy.type-seed",
    "sha256": "e9fd54739d0ca7b0ce44eba9fd920040035f25093f58acd7358e410d78d98a6b",
    "access": "read",
    "parameters": [
      {
        "dataType": "text",
        "nullable": false
      },
      {
        "dataType": "text",
        "nullable": false
      },
      {
        "dataType": "text",
        "nullable": false
      },
      {
        "dataType": "integer",
        "nullable": false
      },
      {
        "dataType": "integer",
        "nullable": true
      }
    ],
    "columns": [
      {
        "dataType": "text",
        "nullable": false
      },
      {
        "dataType": "text",
        "nullable": false
      }
    ]
  },
  {
    "field": "legacyInheritanceSeed",
    "path": "data/duplicate-merge-legacy-inheritance-seed.v1.sql",
    "id": "literature.duplicate-merge.legacy.inheritance-seed",
    "sha256": "d744395f455f9c942b5823715debcacb7dc94dd58fa20f3613efc7cc45ad1e71",
    "access": "read",
    "parameters": [
      {
        "dataType": "text",
        "nullable": false
      }
    ],
    "columns": [
      {
        "dataType": "text",
        "nullable": false
      },
      {
        "dataType": "text",
        "nullable": false
      }
    ]
  },
  {
    "field": "legacyRepairSeed",
    "path": "data/duplicate-merge-legacy-repair-seed.v1.sql",
    "id": "literature.duplicate-merge.legacy.repair-seed",
    "sha256": "6b97dda7ae3abf405807ce4b78866b1453bb5d0bb993c0e3b6308586ebfa1ebf",
    "access": "read",
    "parameters": [
      {
        "dataType": "integer",
        "nullable": false
      }
    ],
    "columns": [
      {
        "dataType": "text",
        "nullable": false
      },
      {
        "dataType": "text",
        "nullable": false
      }
    ]
  },
  {
    "field": "legacyLinkedStatement",
    "path": "data/duplicate-merge-legacy-linked-statement.v1.sql",
    "id": "literature.duplicate-merge.legacy.linked-statement",
    "sha256": "3f441c4da6e188617ee75a536f81c1e4d8cffe16072cf47c2ca2dcc0d3eabe19",
    "access": "read",
    "parameters": [
      {
        "dataType": "text",
        "nullable": false
      },
      {
        "dataType": "text",
        "nullable": false
      },
      {
        "dataType": "text",
        "nullable": false
      }
    ],
    "columns": [
      {
        "dataType": "text",
        "nullable": false
      },
      {
        "dataType": "text",
        "nullable": false
      },
      {
        "dataType": "text",
        "nullable": false
      },
      {
        "dataType": "text",
        "nullable": false
      }
    ]
  },
  {
    "field": "legacyMembershipStatement",
    "path": "data/duplicate-merge-legacy-membership-statement.v1.sql",
    "id": "literature.duplicate-merge.legacy.membership-statement",
    "sha256": "06688429b11ef0f63637e4d7868c7468b33a93d4a5390ec1fc80e07f961ad089",
    "access": "read",
    "parameters": [
      {
        "dataType": "text",
        "nullable": false
      },
      {
        "dataType": "text",
        "nullable": false
      },
      {
        "dataType": "text",
        "nullable": false
      }
    ],
    "columns": [
      {
        "dataType": "text",
        "nullable": false
      },
      {
        "dataType": "text",
        "nullable": false
      },
      {
        "dataType": "text",
        "nullable": false
      },
      {
        "dataType": "text",
        "nullable": false
      }
    ]
  },
  {
    "field": "legacyAssignmentStatement",
    "path": "data/duplicate-merge-legacy-assignment-statement.v1.sql",
    "id": "literature.duplicate-merge.legacy.assignment-statement",
    "sha256": "e8431dd83cd3eef12c44a6d982ec2f3d3d185a03636943112b853a91894d2894",
    "access": "read",
    "parameters": [
      {
        "dataType": "text",
        "nullable": false
      },
      {
        "dataType": "text",
        "nullable": false
      },
      {
        "dataType": "text",
        "nullable": false
      },
      {
        "dataType": "text",
        "nullable": false
      }
    ],
    "columns": [
      {
        "dataType": "text",
        "nullable": false
      },
      {
        "dataType": "text",
        "nullable": false
      },
      {
        "dataType": "text",
        "nullable": false
      },
      {
        "dataType": "text",
        "nullable": false
      }
    ]
  },
  {
    "field": "legacyRelationForwardStatement",
    "path": "data/duplicate-merge-legacy-relation-forward-statement.v1.sql",
    "id": "literature.duplicate-merge.legacy.relation-forward-statement",
    "sha256": "801367809cae0a83f46c21299019465bdf6b592f8c30e7d4259bf51388edaf31",
    "access": "read",
    "parameters": [
      {
        "dataType": "text",
        "nullable": false
      },
      {
        "dataType": "text",
        "nullable": false
      },
      {
        "dataType": "text",
        "nullable": false
      },
      {
        "dataType": "text",
        "nullable": true
      },
      {
        "dataType": "text",
        "nullable": true
      }
    ],
    "columns": [
      {
        "dataType": "text",
        "nullable": false
      },
      {
        "dataType": "text",
        "nullable": false
      },
      {
        "dataType": "text",
        "nullable": false
      },
      {
        "dataType": "text",
        "nullable": false
      }
    ]
  },
  {
    "field": "legacyRelationReverseStatement",
    "path": "data/duplicate-merge-legacy-relation-reverse-statement.v1.sql",
    "id": "literature.duplicate-merge.legacy.relation-reverse-statement",
    "sha256": "6954a3cf66f447126fdc1050798f971e49b5956974a0e028de9bfe09d0908fe8",
    "access": "read",
    "parameters": [
      {
        "dataType": "text",
        "nullable": false
      },
      {
        "dataType": "text",
        "nullable": false
      },
      {
        "dataType": "text",
        "nullable": false
      },
      {
        "dataType": "text",
        "nullable": true
      },
      {
        "dataType": "integer",
        "nullable": true
      }
    ],
    "columns": [
      {
        "dataType": "text",
        "nullable": false
      },
      {
        "dataType": "text",
        "nullable": false
      },
      {
        "dataType": "text",
        "nullable": false
      },
      {
        "dataType": "text",
        "nullable": false
      }
    ]
  },
  {
    "field": "legacyPreferredTermId",
    "path": "data/duplicate-merge-legacy-preferred-term-id.v1.sql",
    "id": "literature.duplicate-merge.legacy.preferred-term-id",
    "sha256": "7752ff3e312dd808fb760bf61f1544912727667ab1295a89cb95aae639b3c9b1",
    "access": "read",
    "parameters": [
      {
        "dataType": "text",
        "nullable": false
      }
    ],
    "columns": [
      {
        "dataType": "text",
        "nullable": false
      }
    ]
  },
  {
    "field": "legacyTermInput",
    "path": "data/duplicate-merge-legacy-term-input.v1.sql",
    "id": "literature.duplicate-merge.legacy.term-input",
    "sha256": "9a702b9ad1fcaf67768bf4d4c7a58dda48e93ec2e1110808c2ec9d34e38243b6",
    "access": "read",
    "parameters": [
      {
        "dataType": "text",
        "nullable": false
      }
    ],
    "columns": [
      {
        "dataType": "text",
        "nullable": true
      },
      {
        "dataType": "text",
        "nullable": true
      },
      {
        "dataType": "text",
        "nullable": false
      },
      {
        "dataType": "text",
        "nullable": false
      },
      {
        "dataType": "text",
        "nullable": false
      }
    ]
  },
  {
    "field": "legacyNameResolve",
    "path": "data/duplicate-merge-legacy-name-resolve.v1.sql",
    "id": "literature.duplicate-merge.legacy.name-resolve",
    "sha256": "e831e303b5fa84cb9cd4baaf4bfe4c0b2d8b248c34464f9c91d752cdf4f1c78c",
    "access": "read",
    "parameters": [
      {
        "dataType": "text",
        "nullable": false
      }
    ],
    "columns": [
      {
        "dataType": "text",
        "nullable": false
      }
    ]
  },
  {
    "field": "legacyConceptDetails",
    "path": "data/duplicate-merge-legacy-concept-details.v1.sql",
    "id": "literature.duplicate-merge.legacy.concept-details",
    "sha256": "b72c96b53cceea2e452dbbd82873f3ac235b58367f0593b3e1aa67a22f39d54d",
    "access": "read",
    "parameters": [
      {
        "dataType": "text",
        "nullable": false
      },
      {
        "dataType": "text",
        "nullable": false
      }
    ],
    "columns": [
      {
        "dataType": "text",
        "nullable": true
      },
      {
        "dataType": "text",
        "nullable": true
      },
      {
        "dataType": "text",
        "nullable": false
      },
      {
        "dataType": "text",
        "nullable": false
      },
      {
        "dataType": "text",
        "nullable": false
      },
      {
        "dataType": "text",
        "nullable": false
      },
      {
        "dataType": "text",
        "nullable": false
      },
      {
        "dataType": "text",
        "nullable": false
      }
    ]
  },
  {
    "field": "legacyRenderConcept",
    "path": "data/duplicate-merge-legacy-render-concept.v1.sql",
    "id": "literature.duplicate-merge.legacy.render-concept",
    "sha256": "f0206390c401766642769a9ce2b9920dd05531e2a080492aca38ce24277b626e",
    "access": "read",
    "parameters": [
      {
        "dataType": "text",
        "nullable": false
      }
    ],
    "columns": [
      {
        "dataType": "text",
        "nullable": false
      },
      {
        "dataType": "text",
        "nullable": false
      },
      {
        "dataType": "text",
        "nullable": false
      }
    ]
  },
  {
    "field": "legacyRepairWrap",
    "path": "data/duplicate-merge-legacy-repair-wrap.v1.sql",
    "id": "literature.duplicate-merge.legacy.repair-wrap",
    "sha256": "bd05ef03634125556bd23bb0c17565da2caa9c409c2f8511a7549a68a6d59ca8",
    "access": "read",
    "parameters": [
      {
        "dataType": "text",
        "nullable": false
      },
      {
        "dataType": "text",
        "nullable": false
      },
      {
        "dataType": "text",
        "nullable": false
      }
    ],
    "columns": [
      {
        "dataType": "text",
        "nullable": false
      },
      {
        "dataType": "text",
        "nullable": false
      }
    ]
  },
  {
    "field": "legacyCleanupSelect",
    "path": "data/duplicate-merge-legacy-cleanup-select.v1.sql",
    "id": "literature.duplicate-merge.legacy.cleanup-select",
    "sha256": "58c6c037207288243e4c4c049b1b1e98f2913a84d7c2944e4b830558adc2ec41",
    "access": "read",
    "parameters": [
      {
        "dataType": "text",
        "nullable": false
      },
      {
        "dataType": "text",
        "nullable": false
      },
      {
        "dataType": "text",
        "nullable": false
      },
      {
        "dataType": "text",
        "nullable": false
      }
    ],
    "columns": [
      {
        "dataType": "text",
        "nullable": false
      }
    ]
  },
  {
    "field": "legacyReplacePaper",
    "path": "data/duplicate-merge-legacy-replace-paper.v1.sql",
    "id": "literature.duplicate-merge.legacy.replace-paper",
    "sha256": "2005326f1b1403a8dba780de799543ced130b60b0bd0b7431efe31ccd9ff284d",
    "access": "read",
    "parameters": [
      {
        "dataType": "text",
        "nullable": false
      },
      {
        "dataType": "text",
        "nullable": false
      },
      {
        "dataType": "text",
        "nullable": false
      }
    ],
    "columns": [
      {
        "dataType": "text",
        "nullable": false
      }
    ]
  },
  {
    "field": "semanticSpacePolicy",
    "path": "data/duplicate-merge-semantic-space-policy.v1.sql",
    "id": "literature.duplicate-merge.semantic-space-policy",
    "sha256": "a7dfb370993be275ca9f64b84010001256dce5baa7388aa60a6d3eb103f4893c",
    "access": "read",
    "parameters": [
      {
        "dataType": "text",
        "nullable": true
      },
      {
        "dataType": "text",
        "nullable": true
      }
    ],
    "columns": [
      {
        "dataType": "text",
        "nullable": false
      },
      {
        "dataType": "text",
        "nullable": false
      },
      {
        "dataType": "text",
        "nullable": false
      },
      {
        "dataType": "integer",
        "nullable": false
      },
      {
        "dataType": "text",
        "nullable": false
      },
      {
        "dataType": "text",
        "nullable": false
      }
    ]
  },
  {
    "field": "semanticGenerationPath",
    "path": "data/duplicate-merge-semantic-generation-path.v1.sql",
    "id": "literature.duplicate-merge.semantic-generation-path",
    "sha256": "e92212c0e92808ec254cd09e4b50efee704e039582069d154b7fc7f687fe6264",
    "access": "read",
    "parameters": [
      {
        "dataType": "text",
        "nullable": false
      },
      {
        "dataType": "integer",
        "nullable": false
      }
    ],
    "columns": [
      {
        "dataType": "text",
        "nullable": false
      }
    ]
  },
  {
    "field": "semanticRecordRowId",
    "path": "data/duplicate-merge-semantic-record-row-id.v1.sql",
    "id": "literature.duplicate-merge.semantic-record-row-id",
    "sha256": "c5df48929563a4a7d8e8e0e4382609acfd10a52531ffbdfea8dd9c6a3466baa9",
    "access": "read",
    "parameters": [
      {
        "dataType": "text",
        "nullable": false
      },
      {
        "dataType": "text",
        "nullable": false
      },
      {
        "dataType": "integer",
        "nullable": false
      }
    ],
    "columns": [
      {
        "dataType": "text",
        "nullable": false
      }
    ]
  },
  {
    "field": "semanticJobIdempotency",
    "path": "data/duplicate-merge-semantic-job-idempotency.v1.sql",
    "id": "literature.duplicate-merge.semantic-job-idempotency",
    "sha256": "7c6564e8b4c824c67fa88198ed84255320dc72c0dd9072db3c4257a72dc3eae5",
    "access": "read",
    "parameters": [
      {
        "dataType": "text",
        "nullable": false
      }
    ],
    "columns": [
      {
        "dataType": "text",
        "nullable": false
      }
    ]
  },
  {
    "field": "legacyTermMetadata",
    "path": "data/duplicate-merge-legacy-term-metadata.v1.sql",
    "id": "literature.duplicate-merge.legacy.term-metadata",
    "sha256": "a0f1566fb2649bbcf10021cbc3c139f634973b5c6ba143c061aeb8d6c3edc1ab",
    "access": "read",
    "parameters": [],
    "columns": [
      {
        "dataType": "text",
        "nullable": false
      },
      {
        "dataType": "text",
        "nullable": false
      },
      {
        "dataType": "integer",
        "nullable": false
      },
      {
        "dataType": "text",
        "nullable": false
      },
      {
        "dataType": "text",
        "nullable": false
      }
    ]
  },
  {
    "field": "legacyConceptMetadata",
    "path": "data/duplicate-merge-legacy-concept-metadata.v1.sql",
    "id": "literature.duplicate-merge.legacy.concept-metadata",
    "sha256": "19c857bb987da688a6a94fddf2d19e13f5891743a94a0133802dee051daab732",
    "access": "read",
    "parameters": [],
    "columns": [
      {
        "dataType": "text",
        "nullable": false
      },
      {
        "dataType": "text",
        "nullable": false
      },
      {
        "dataType": "integer",
        "nullable": false
      },
      {
        "dataType": "text",
        "nullable": false
      },
      {
        "dataType": "text",
        "nullable": false
      }
    ]
  },
  {
    "field": "legacyRepairSkip",
    "path": "data/duplicate-merge-legacy-repair-skip.v1.sql",
    "id": "literature.duplicate-merge.legacy.repair-skip",
    "sha256": "69b4968029f60b54e019a59fe31f4535a135d4e737843138bd94718e7f68c007",
    "access": "read",
    "parameters": [
      {
        "dataType": "integer",
        "nullable": false
      }
    ],
    "columns": [
      {
        "dataType": "integer",
        "nullable": false
      }
    ]
  },
  {
    "field": "legacyConceptDeleteError",
    "path": "data/duplicate-merge-legacy-concept-delete-error.v1.sql",
    "id": "literature.duplicate-merge.legacy.concept-delete-error",
    "sha256": "e19c45b089ce5610de8c1f607eff39244dccf937c611bbc806de74646f39a93b",
    "access": "read",
    "parameters": [
      {
        "dataType": "integer",
        "nullable": false
      }
    ],
    "columns": [
      {
        "dataType": "text",
        "nullable": true
      }
    ]
  },
  {
    "field": "legacyNalInsertPolicy",
    "path": "data/duplicate-merge-legacy-nal-insert-policy.v1.sql",
    "id": "literature.duplicate-merge.legacy.nal-insert-policy",
    "sha256": "8b5a590fc4aca17381f50db485997592cd2e90148f31780164b5b4fa038f2701",
    "access": "read",
    "parameters": [
      {
        "dataType": "text",
        "nullable": false
      },
      {
        "dataType": "text",
        "nullable": false
      },
      {
        "dataType": "text",
        "nullable": false
      }
    ],
    "columns": [
      {
        "dataType": "text",
        "nullable": true
      }
    ]
  }
] as const;
export class MergeRuleResources{
 readonly legacyMembershipSeed:AcceptedDataResource;
 readonly legacyTaggedSeed:AcceptedDataResource;
 readonly legacyCollectionSeed:AcceptedDataResource;
 readonly legacyLinkedSeed:AcceptedDataResource;
 readonly legacyTypeProbeRequired:AcceptedDataResource;
 readonly legacyTypeSeed:AcceptedDataResource;
 readonly legacyInheritanceSeed:AcceptedDataResource;
 readonly legacyRepairSeed:AcceptedDataResource;
 readonly legacyLinkedStatement:AcceptedDataResource;
 readonly legacyMembershipStatement:AcceptedDataResource;
 readonly legacyAssignmentStatement:AcceptedDataResource;
 readonly legacyRelationForwardStatement:AcceptedDataResource;
 readonly legacyRelationReverseStatement:AcceptedDataResource;
 readonly legacyPreferredTermId:AcceptedDataResource;
 readonly legacyTermInput:AcceptedDataResource;
 readonly legacyNameResolve:AcceptedDataResource;
 readonly legacyConceptDetails:AcceptedDataResource;
 readonly legacyRenderConcept:AcceptedDataResource;
 readonly legacyRepairWrap:AcceptedDataResource;
 readonly legacyCleanupSelect:AcceptedDataResource;
 readonly legacyReplacePaper:AcceptedDataResource;
 readonly semanticSpacePolicy:AcceptedDataResource;
 readonly semanticGenerationPath:AcceptedDataResource;
 readonly semanticRecordRowId:AcceptedDataResource;
 readonly semanticJobIdempotency:AcceptedDataResource;
 readonly legacyTermMetadata:AcceptedDataResource;
 readonly legacyConceptMetadata:AcceptedDataResource;
 readonly legacyRepairSkip:AcceptedDataResource;
 readonly legacyConceptDeleteError:AcceptedDataResource;
 readonly legacyNalInsertPolicy:AcceptedDataResource;
 private constructor(values:ReadonlyMap<string,AcceptedDataResource>){this.legacyMembershipSeed=values.get("legacyMembershipSeed")!;this.legacyTaggedSeed=values.get("legacyTaggedSeed")!;this.legacyCollectionSeed=values.get("legacyCollectionSeed")!;this.legacyLinkedSeed=values.get("legacyLinkedSeed")!;this.legacyTypeProbeRequired=values.get("legacyTypeProbeRequired")!;this.legacyTypeSeed=values.get("legacyTypeSeed")!;this.legacyInheritanceSeed=values.get("legacyInheritanceSeed")!;this.legacyRepairSeed=values.get("legacyRepairSeed")!;this.legacyLinkedStatement=values.get("legacyLinkedStatement")!;this.legacyMembershipStatement=values.get("legacyMembershipStatement")!;this.legacyAssignmentStatement=values.get("legacyAssignmentStatement")!;this.legacyRelationForwardStatement=values.get("legacyRelationForwardStatement")!;this.legacyRelationReverseStatement=values.get("legacyRelationReverseStatement")!;this.legacyPreferredTermId=values.get("legacyPreferredTermId")!;this.legacyTermInput=values.get("legacyTermInput")!;this.legacyNameResolve=values.get("legacyNameResolve")!;this.legacyConceptDetails=values.get("legacyConceptDetails")!;this.legacyRenderConcept=values.get("legacyRenderConcept")!;this.legacyRepairWrap=values.get("legacyRepairWrap")!;this.legacyCleanupSelect=values.get("legacyCleanupSelect")!;this.legacyReplacePaper=values.get("legacyReplacePaper")!;this.semanticSpacePolicy=values.get("semanticSpacePolicy")!;this.semanticGenerationPath=values.get("semanticGenerationPath")!;this.semanticRecordRowId=values.get("semanticRecordRowId")!;this.semanticJobIdempotency=values.get("semanticJobIdempotency")!;this.legacyTermMetadata=values.get("legacyTermMetadata")!;this.legacyConceptMetadata=values.get("legacyConceptMetadata")!;this.legacyRepairSkip=values.get("legacyRepairSkip")!;this.legacyConceptDeleteError=values.get("legacyConceptDeleteError")!;this.legacyNalInsertPolicy=values.get("legacyNalInsertPolicy")!;}
 static async load(catalog:RuntimePluginCatalog,package_:RuntimePluginPackage){const values=new Map<string,AcceptedDataResource>();for(const spec of SPECS)values.set(spec.field,await AcceptedDataResource.load(catalog,package_,'literature_library',spec.path,{id:spec.id,version:1,sha256:spec.sha256,access:spec.access,parameters:[...spec.parameters],columns:[...spec.columns]}));return new MergeRuleResources(values);}
 clone(){return new MergeRuleResources(new Map([["legacyMembershipSeed",this.legacyMembershipSeed.clone()],["legacyTaggedSeed",this.legacyTaggedSeed.clone()],["legacyCollectionSeed",this.legacyCollectionSeed.clone()],["legacyLinkedSeed",this.legacyLinkedSeed.clone()],["legacyTypeProbeRequired",this.legacyTypeProbeRequired.clone()],["legacyTypeSeed",this.legacyTypeSeed.clone()],["legacyInheritanceSeed",this.legacyInheritanceSeed.clone()],["legacyRepairSeed",this.legacyRepairSeed.clone()],["legacyLinkedStatement",this.legacyLinkedStatement.clone()],["legacyMembershipStatement",this.legacyMembershipStatement.clone()],["legacyAssignmentStatement",this.legacyAssignmentStatement.clone()],["legacyRelationForwardStatement",this.legacyRelationForwardStatement.clone()],["legacyRelationReverseStatement",this.legacyRelationReverseStatement.clone()],["legacyPreferredTermId",this.legacyPreferredTermId.clone()],["legacyTermInput",this.legacyTermInput.clone()],["legacyNameResolve",this.legacyNameResolve.clone()],["legacyConceptDetails",this.legacyConceptDetails.clone()],["legacyRenderConcept",this.legacyRenderConcept.clone()],["legacyRepairWrap",this.legacyRepairWrap.clone()],["legacyCleanupSelect",this.legacyCleanupSelect.clone()],["legacyReplacePaper",this.legacyReplacePaper.clone()],["semanticSpacePolicy",this.semanticSpacePolicy.clone()],["semanticGenerationPath",this.semanticGenerationPath.clone()],["semanticRecordRowId",this.semanticRecordRowId.clone()],["semanticJobIdempotency",this.semanticJobIdempotency.clone()],["legacyTermMetadata",this.legacyTermMetadata.clone()],["legacyConceptMetadata",this.legacyConceptMetadata.clone()],["legacyRepairSkip",this.legacyRepairSkip.clone()],["legacyConceptDeleteError",this.legacyConceptDeleteError.clone()],["legacyNalInsertPolicy",this.legacyNalInsertPolicy.clone()]]));}
}
