// Original fixed resource grants, mechanically transferred from literature_duplicate_undo/resources.rs at c54f796.
import type {RuntimePluginCatalog,RuntimePluginPackage} from '../index.mts';
import {AcceptedDataResource} from '../data.mts';
const SPECS=[
  {
    "field": "header",
    "path": "data/duplicate-undo-header.v1.sql",
    "id": "literature.duplicate-undo.header",
    "sha256": "c3f06f758ae8f61008cf87967b18a874c6c7ef8f3996d21613733901921257ee",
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
    "field": "collectionRevision",
    "path": "data/duplicate-undo-collection-revision.v1.sql",
    "id": "literature.duplicate-undo.collection-revision",
    "sha256": "0638f464e3ed8b6b01a469fe41e980eb8b1c6e5445b6b3c2becc9d15649cc3d0",
    "access": "read",
    "parameters": [],
    "columns": [
      {
        "dataType": "integer",
        "nullable": false
      }
    ]
  },
  {
    "field": "collectionCollections",
    "path": "data/duplicate-undo-collection-collections.v1.sql",
    "id": "literature.duplicate-undo.collection-collections",
    "sha256": "c31f3be5c7b06c8211f360cd46a5ea303ae9971f0291f36007a7fe9612aed787",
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
        "dataType": "text",
        "nullable": false
      },
      {
        "dataType": "text",
        "nullable": true
      }
    ]
  },
  {
    "field": "collectionTypes",
    "path": "data/duplicate-undo-collection-types.v1.sql",
    "id": "literature.duplicate-undo.collection-types",
    "sha256": "ebe6c7c433c7ae75de58853efada58d13eb1e775c3624627f3ac4d8a63856f17",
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
        "dataType": "text",
        "nullable": false
      },
      {
        "dataType": "integer",
        "nullable": false
      },
      {
        "dataType": "integer",
        "nullable": false
      }
    ]
  },
  {
    "field": "collectionRelations",
    "path": "data/duplicate-undo-collection-relations.v1.sql",
    "id": "literature.duplicate-undo.collection-relations",
    "sha256": "de7d852f700d9ddb6775fe34f0e2dea6ec11f29b517fb0e580529f2b6ba6c2ce",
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
    "field": "collectionMemberships",
    "path": "data/duplicate-undo-collection-memberships.v1.sql",
    "id": "literature.duplicate-undo.collection-memberships",
    "sha256": "5476cf7f3a248d6045825e6c81274f684649a5aacc9d2bc01b875dd8d2743fb4",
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
      }
    ]
  },
  {
    "field": "collectionAssignments",
    "path": "data/duplicate-undo-collection-assignments.v1.sql",
    "id": "literature.duplicate-undo.collection-assignments",
    "sha256": "d4863f31b212bb8fd51f0bbf33ad9d624fcbac6a9cacc01a624ad25aa5b77f2e",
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
      }
    ]
  },
  {
    "field": "nalRevision",
    "path": "data/nal-bootstrap-state-revision.v1.sql",
    "id": "literature.nal-bootstrap.state-revision",
    "sha256": "2ba220db09049103ad7cda0f18f097787b8d61a327c144eaa1eb3ec924a9d811",
    "access": "read",
    "parameters": [],
    "columns": [
      {
        "dataType": "integer",
        "nullable": false
      }
    ]
  },
  {
    "field": "nalConcepts",
    "path": "data/nal-bootstrap-state-concepts.v1.sql",
    "id": "literature.nal-bootstrap.state-concepts",
    "sha256": "2d9070c314584c91d56271db2c5fa7c429abb8a4a6543fbb959ea180bb583d68",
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
      }
    ]
  },
  {
    "field": "nalStatements",
    "path": "data/nal-bootstrap-state-statements.v1.sql",
    "id": "literature.nal-bootstrap.state-statements",
    "sha256": "0aa93e785efe07d4e3ee5a9edda8b88d0e38157f3302dad280eeaac3445c0599",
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
    "field": "nalAnnotations",
    "path": "data/nal-bootstrap-state-annotations.v1.sql",
    "id": "literature.nal-bootstrap.state-annotations",
    "sha256": "c7f5efbad3a3cd467900dcd292fd374c50944ddaccd121b47ac31654032b07df",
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
    "field": "nalRules",
    "path": "data/nal-bootstrap-state-rules.v1.sql",
    "id": "literature.nal-bootstrap.state-rules",
    "sha256": "26139b905d3d915f6a3d605108a36bf1169f2e5ed07846a29892ff4a2e2ba923",
    "access": "read",
    "parameters": [],
    "columns": [
      {
        "dataType": "text",
        "nullable": false
      }
    ]
  },
  {
    "field": "deleteStatement",
    "path": "data/duplicate-undo-delete-statement.v1.sql",
    "id": "literature.duplicate-undo.delete-statement",
    "sha256": "34e95978a9692d960886e928deb7d7335719232edfa04e3a923eda9c7a30ecea",
    "access": "write",
    "parameters": [
      {
        "dataType": "text",
        "nullable": false
      }
    ],
    "columns": []
  },
  {
    "field": "deleteAnnotation",
    "path": "data/duplicate-undo-delete-annotation.v1.sql",
    "id": "literature.duplicate-undo.delete-annotation",
    "sha256": "458fa0f3d96cbc162ed581c0412bd55b60cfb400c173c48ae778e74bdf345e00",
    "access": "write",
    "parameters": [
      {
        "dataType": "text",
        "nullable": false
      }
    ],
    "columns": []
  },
  {
    "field": "incrementNalRevision",
    "path": "data/duplicate-undo-increment-nal-revision.v1.sql",
    "id": "literature.duplicate-undo.increment-nal-revision",
    "sha256": "5a3bbfaec5a693ea4f8161f938ef9e06062ed8e76783e3ca5f536283ba731100",
    "access": "write",
    "parameters": [],
    "columns": []
  },
  {
    "field": "deleteAssignment",
    "path": "data/duplicate-undo-delete-assignment.v1.sql",
    "id": "literature.duplicate-undo.delete-assignment",
    "sha256": "d62b1ec37578c65b9273d56404c0a959df39d171fe1f9d6af894385610f67272",
    "access": "write",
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
    "columns": []
  },
  {
    "field": "deleteMembership",
    "path": "data/duplicate-undo-delete-membership.v1.sql",
    "id": "literature.duplicate-undo.delete-membership",
    "sha256": "ddcb8a64296591ef12452860ff0002f9d5aee1c1f47d5081e4f473b2a87b9e08",
    "access": "write",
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
    "columns": []
  },
  {
    "field": "incrementCollectionRevision",
    "path": "data/duplicate-undo-increment-collection-revision.v1.sql",
    "id": "literature.duplicate-undo.increment-collection-revision",
    "sha256": "12ea366dcd0e087573739546fb896d833fbe8c049d7f79f6f3af26c9c989157e",
    "access": "write",
    "parameters": [],
    "columns": []
  },
  {
    "field": "restoreAnchor",
    "path": "data/duplicate-undo-restore-anchor.v1.sql",
    "id": "literature.duplicate-undo.restore-anchor",
    "sha256": "ff611eade5bf79ec8c5a7464007ca0dabfd7f57bec6a3584b0447ae9acc66d4c",
    "access": "write",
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
    "columns": []
  },
  {
    "field": "restoreReadingSources",
    "path": "data/duplicate-undo-restore-reading-sources.v1.sql",
    "id": "literature.duplicate-undo.restore-reading-sources",
    "sha256": "28d6958dea86d0c85ab9d4b52b8826d6eede2c63d6824723eb67e1b57c6ea726",
    "access": "write",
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
    "columns": []
  },
  {
    "field": "restoreAttachment",
    "path": "data/duplicate-undo-restore-attachment.v1.sql",
    "id": "literature.duplicate-undo.restore-attachment",
    "sha256": "8ca873ca09c82083acb73181bfc6b29b4b63bd42ea90a89b57cffcb835a953a2",
    "access": "write",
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
    "columns": []
  },
  {
    "field": "restoreReadingState",
    "path": "data/duplicate-undo-restore-reading-state.v1.sql",
    "id": "literature.duplicate-undo.restore-reading-state",
    "sha256": "48aaa5ef79e16a0a963b6f92cc6da3ce8f234d7ec218430d2e1824b104c6ea3e",
    "access": "write",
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
    "columns": []
  },
  {
    "field": "restoreIdentifier",
    "path": "data/duplicate-undo-restore-identifier.v1.sql",
    "id": "literature.duplicate-undo.restore-identifier",
    "sha256": "96e996ccbe7c268a94cfe9a64cca0038ab171b245cc96e1d361066185211e17b",
    "access": "write",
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
    "columns": []
  },
  {
    "field": "deleteProject",
    "path": "data/duplicate-undo-delete-project.v1.sql",
    "id": "literature.duplicate-undo.delete-project",
    "sha256": "5698f752fd66e1db7b5d12d17807ca8645a2ff20c613242a1cdd7b25fe45c0d5",
    "access": "write",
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
    "columns": []
  },
  {
    "field": "deleteTag",
    "path": "data/duplicate-undo-delete-tag.v1.sql",
    "id": "literature.duplicate-undo.delete-tag",
    "sha256": "f89ddfaf93275c12cde8b9b1d8980b5ddcf450654b88e5488a15a69de7e48519",
    "access": "write",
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
    "columns": []
  },
  {
    "field": "deleteProvenance",
    "path": "data/duplicate-undo-delete-provenance.v1.sql",
    "id": "literature.duplicate-undo.delete-provenance",
    "sha256": "b45ffd69d4c89a05bc337b90006b36730b61eac3c502ee46cad0446f756daea8",
    "access": "write",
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
    "columns": []
  },
  {
    "field": "restoreArchive",
    "path": "data/duplicate-undo-restore-archive.v1.sql",
    "id": "literature.duplicate-undo.restore-archive",
    "sha256": "01946f81a9fb45ee7af5c051b02c57f177552c23d88cc8f3f6e9e94f4a07c458",
    "access": "write",
    "parameters": [
      {
        "dataType": "text",
        "nullable": false
      },
      {
        "dataType": "text",
        "nullable": true
      }
    ],
    "columns": []
  },
  {
    "field": "resetCandidate",
    "path": "data/duplicate-undo-reset-candidate.v1.sql",
    "id": "literature.duplicate-undo.reset-candidate",
    "sha256": "5de78aac45bf719d96191acab0f6ce2441769b19d79eba9ad3898354acffe3b9",
    "access": "write",
    "parameters": [
      {
        "dataType": "text",
        "nullable": false
      }
    ],
    "columns": []
  },
  {
    "field": "markUndone",
    "path": "data/duplicate-undo-mark-undone.v1.sql",
    "id": "literature.duplicate-undo.mark-undone",
    "sha256": "91c5f8a2f9da1bc90300d1b13b4008d57376daf1bac183ab50233b097fd751fe",
    "access": "write",
    "parameters": [
      {
        "dataType": "text",
        "nullable": false
      }
    ],
    "columns": []
  },
  {
    "field": "searchDelete",
    "path": "data/duplicate-undo-search-delete.v1.sql",
    "id": "literature.duplicate-undo.search-delete",
    "sha256": "715c7a5add6de4717ac9e65b14e27cfabe82ede482fda066a46ae900837ea9fe",
    "access": "write",
    "parameters": [
      {
        "dataType": "text",
        "nullable": false
      }
    ],
    "columns": []
  },
  {
    "field": "searchInsert",
    "path": "data/duplicate-undo-search-insert.v1.sql",
    "id": "literature.duplicate-undo.search-insert",
    "sha256": "2b090db8c7abc5eaa72bfafdaf1ca5320a2347d6fc3adb1ed77e2b81824cc85f",
    "access": "write",
    "parameters": [
      {
        "dataType": "text",
        "nullable": false
      }
    ],
    "columns": []
  },
  {
    "field": "collectionScope",
    "path": "data/duplicate-undo-collection-scope.v1.sql",
    "id": "literature.duplicate-undo.collection-scope",
    "sha256": "55ab9580b79f8c70b8ed40c1a4717541ec530eb5013b1bd49dd65b709173798a",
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
      }
    ]
  },
  {
    "field": "statementScope",
    "path": "data/duplicate-undo-statement-scope.v1.sql",
    "id": "literature.duplicate-undo.statement-scope",
    "sha256": "2ae437cc4a76b2f907a97092c0f5bc11343f63a30781d57d91a9c83cbb53489d",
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
      }
    ]
  },
  {
    "field": "annotationScope",
    "path": "data/duplicate-undo-annotation-scope.v1.sql",
    "id": "literature.duplicate-undo.annotation-scope",
    "sha256": "f3d82c7a2a5dd143c2d6b0f1ec08e87fa93ed3fc22617220aae9aa87c8a01908",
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
      }
    ]
  },
  {
    "field": "vectorEqual",
    "path": "data/duplicate-undo-vector-equal.v1.sql",
    "id": "literature.duplicate-undo.vector-equal",
    "sha256": "7967cf96f86a67f06db2ab624e06d2d3152822cbce7a620221a5245366aa431a",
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
        "dataType": "integer",
        "nullable": false
      }
    ]
  }
] as const;
export class UndoResources{
 readonly header:AcceptedDataResource;
 readonly collectionRevision:AcceptedDataResource;
 readonly collectionCollections:AcceptedDataResource;
 readonly collectionTypes:AcceptedDataResource;
 readonly collectionRelations:AcceptedDataResource;
 readonly collectionMemberships:AcceptedDataResource;
 readonly collectionAssignments:AcceptedDataResource;
 readonly nalRevision:AcceptedDataResource;
 readonly nalConcepts:AcceptedDataResource;
 readonly nalStatements:AcceptedDataResource;
 readonly nalAnnotations:AcceptedDataResource;
 readonly nalRules:AcceptedDataResource;
 readonly deleteStatement:AcceptedDataResource;
 readonly deleteAnnotation:AcceptedDataResource;
 readonly incrementNalRevision:AcceptedDataResource;
 readonly deleteAssignment:AcceptedDataResource;
 readonly deleteMembership:AcceptedDataResource;
 readonly incrementCollectionRevision:AcceptedDataResource;
 readonly restoreAnchor:AcceptedDataResource;
 readonly restoreReadingSources:AcceptedDataResource;
 readonly restoreAttachment:AcceptedDataResource;
 readonly restoreReadingState:AcceptedDataResource;
 readonly restoreIdentifier:AcceptedDataResource;
 readonly deleteProject:AcceptedDataResource;
 readonly deleteTag:AcceptedDataResource;
 readonly deleteProvenance:AcceptedDataResource;
 readonly restoreArchive:AcceptedDataResource;
 readonly resetCandidate:AcceptedDataResource;
 readonly markUndone:AcceptedDataResource;
 readonly searchDelete:AcceptedDataResource;
 readonly searchInsert:AcceptedDataResource;
 readonly collectionScope:AcceptedDataResource;
 readonly statementScope:AcceptedDataResource;
 readonly annotationScope:AcceptedDataResource;
 readonly vectorEqual:AcceptedDataResource;
 private constructor(values:ReadonlyMap<string,AcceptedDataResource>){this.header=values.get("header")!;this.collectionRevision=values.get("collectionRevision")!;this.collectionCollections=values.get("collectionCollections")!;this.collectionTypes=values.get("collectionTypes")!;this.collectionRelations=values.get("collectionRelations")!;this.collectionMemberships=values.get("collectionMemberships")!;this.collectionAssignments=values.get("collectionAssignments")!;this.nalRevision=values.get("nalRevision")!;this.nalConcepts=values.get("nalConcepts")!;this.nalStatements=values.get("nalStatements")!;this.nalAnnotations=values.get("nalAnnotations")!;this.nalRules=values.get("nalRules")!;this.deleteStatement=values.get("deleteStatement")!;this.deleteAnnotation=values.get("deleteAnnotation")!;this.incrementNalRevision=values.get("incrementNalRevision")!;this.deleteAssignment=values.get("deleteAssignment")!;this.deleteMembership=values.get("deleteMembership")!;this.incrementCollectionRevision=values.get("incrementCollectionRevision")!;this.restoreAnchor=values.get("restoreAnchor")!;this.restoreReadingSources=values.get("restoreReadingSources")!;this.restoreAttachment=values.get("restoreAttachment")!;this.restoreReadingState=values.get("restoreReadingState")!;this.restoreIdentifier=values.get("restoreIdentifier")!;this.deleteProject=values.get("deleteProject")!;this.deleteTag=values.get("deleteTag")!;this.deleteProvenance=values.get("deleteProvenance")!;this.restoreArchive=values.get("restoreArchive")!;this.resetCandidate=values.get("resetCandidate")!;this.markUndone=values.get("markUndone")!;this.searchDelete=values.get("searchDelete")!;this.searchInsert=values.get("searchInsert")!;this.collectionScope=values.get("collectionScope")!;this.statementScope=values.get("statementScope")!;this.annotationScope=values.get("annotationScope")!;this.vectorEqual=values.get("vectorEqual")!;}
 static async load(catalog:RuntimePluginCatalog,package_:RuntimePluginPackage){const values=new Map<string,AcceptedDataResource>();for(const spec of SPECS)values.set(spec.field,await AcceptedDataResource.load(catalog,package_,'literature_library',spec.path,{id:spec.id,version:1,sha256:spec.sha256,access:spec.access,parameters:[...spec.parameters],columns:[...spec.columns]}));return new UndoResources(values);}
 clone(){return new UndoResources(new Map([["header",this.header.clone()],["collectionRevision",this.collectionRevision.clone()],["collectionCollections",this.collectionCollections.clone()],["collectionTypes",this.collectionTypes.clone()],["collectionRelations",this.collectionRelations.clone()],["collectionMemberships",this.collectionMemberships.clone()],["collectionAssignments",this.collectionAssignments.clone()],["nalRevision",this.nalRevision.clone()],["nalConcepts",this.nalConcepts.clone()],["nalStatements",this.nalStatements.clone()],["nalAnnotations",this.nalAnnotations.clone()],["nalRules",this.nalRules.clone()],["deleteStatement",this.deleteStatement.clone()],["deleteAnnotation",this.deleteAnnotation.clone()],["incrementNalRevision",this.incrementNalRevision.clone()],["deleteAssignment",this.deleteAssignment.clone()],["deleteMembership",this.deleteMembership.clone()],["incrementCollectionRevision",this.incrementCollectionRevision.clone()],["restoreAnchor",this.restoreAnchor.clone()],["restoreReadingSources",this.restoreReadingSources.clone()],["restoreAttachment",this.restoreAttachment.clone()],["restoreReadingState",this.restoreReadingState.clone()],["restoreIdentifier",this.restoreIdentifier.clone()],["deleteProject",this.deleteProject.clone()],["deleteTag",this.deleteTag.clone()],["deleteProvenance",this.deleteProvenance.clone()],["restoreArchive",this.restoreArchive.clone()],["resetCandidate",this.resetCandidate.clone()],["markUndone",this.markUndone.clone()],["searchDelete",this.searchDelete.clone()],["searchInsert",this.searchInsert.clone()],["collectionScope",this.collectionScope.clone()],["statementScope",this.statementScope.clone()],["annotationScope",this.annotationScope.clone()],["vectorEqual",this.vectorEqual.clone()]]));}
 packageKey(){return this.header.packageKey();}
}
