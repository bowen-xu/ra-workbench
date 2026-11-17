// Original fixed resource grants, mechanically transferred from literature_duplicate_merge/resources/inner.rs at c54f796.
import type {RuntimePluginCatalog,RuntimePluginPackage} from '../../index.mts';
import {AcceptedDataResource} from '../../data.mts';
const SPECS=[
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
    "field": "nalRevisionIncrement",
    "path": "data/duplicate-undo-increment-nal-revision.v1.sql",
    "id": "literature.duplicate-undo.increment-nal-revision",
    "sha256": "5a3bbfaec5a693ea4f8161f938ef9e06062ed8e76783e3ca5f536283ba731100",
    "access": "write",
    "parameters": [],
    "columns": []
  },
  {
    "field": "collectionRevisionIncrement",
    "path": "data/duplicate-undo-increment-collection-revision.v1.sql",
    "id": "literature.duplicate-undo.increment-collection-revision",
    "sha256": "12ea366dcd0e087573739546fb896d833fbe8c049d7f79f6f3af26c9c989157e",
    "access": "write",
    "parameters": [],
    "columns": []
  },
  {
    "field": "statementRelationKind",
    "path": "data/nal-bootstrap-statement-relation-kind.v1.sql",
    "id": "literature.nal-bootstrap.statement-relation-kind",
    "sha256": "81252276aae029b227371656d8b684cd61aeffa3d2bab72542426076d19712c6",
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
    "field": "statementInsert",
    "path": "data/nal-bootstrap-statement-insert.v1.sql",
    "id": "literature.nal-bootstrap.statement-insert",
    "sha256": "e9c07790e1f98f64b29b55c3aecf5422a4e11d2fe2a417c53b4627223a29fdbc",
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
      },
      {
        "dataType": "text",
        "nullable": false
      }
    ],
    "columns": []
  },
  {
    "field": "copyMemberships",
    "path": "data/duplicate-merge-copy-memberships.v1.sql",
    "id": "literature.duplicate-merge.copy-memberships",
    "sha256": "7d6b25628694788c4004d77691746f2e8af27d0333780797d593fdec6612f06e",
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
    "field": "copyAssignments",
    "path": "data/duplicate-merge-copy-assignments.v1.sql",
    "id": "literature.duplicate-merge.copy-assignments",
    "sha256": "01062770abcae65dcdff59a5ab92cdbed2dc0e7ccead3435179047bd4fdd84b5",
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
    "field": "nalTarget",
    "path": "data/duplicate-merge-nal-target.v1.sql",
    "id": "literature.duplicate-merge.nal-target",
    "sha256": "35989481d992941214496f4fc52cbf96a3f989bd6f45834b4474bf2a7bc8e090",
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
    "field": "insertAnnotation",
    "path": "data/duplicate-merge-insert-annotation.v1.sql",
    "id": "literature.duplicate-merge.insert-annotation",
    "sha256": "26e6cccc743bcad1411a865c799b57cd1e5a37cf306a53ddc3eca54db7d593b2",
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
    "field": "nalAnnotationNotes",
    "path": "data/duplicate-merge-nal-annotation-notes.v1.sql",
    "id": "literature.duplicate-merge.nal-annotation-notes",
    "sha256": "ce2c0c45ab08fa9494e6136e742e219becf7a9b76bca46b3ef736f439033e5e2",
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
  }
] as const;
export class InnerMergeResources{
 readonly collectionRevision:AcceptedDataResource;
 readonly collectionCollections:AcceptedDataResource;
 readonly collectionTypes:AcceptedDataResource;
 readonly collectionRelations:AcceptedDataResource;
 readonly collectionMemberships:AcceptedDataResource;
 readonly collectionAssignments:AcceptedDataResource;
 readonly collectionScope:AcceptedDataResource;
 readonly statementScope:AcceptedDataResource;
 readonly annotationScope:AcceptedDataResource;
 readonly nalRevisionIncrement:AcceptedDataResource;
 readonly collectionRevisionIncrement:AcceptedDataResource;
 readonly statementRelationKind:AcceptedDataResource;
 readonly statementInsert:AcceptedDataResource;
 readonly copyMemberships:AcceptedDataResource;
 readonly copyAssignments:AcceptedDataResource;
 readonly nalTarget:AcceptedDataResource;
 readonly insertAnnotation:AcceptedDataResource;
 readonly nalAnnotationNotes:AcceptedDataResource;
 private constructor(values:ReadonlyMap<string,AcceptedDataResource>){this.collectionRevision=values.get("collectionRevision")!;this.collectionCollections=values.get("collectionCollections")!;this.collectionTypes=values.get("collectionTypes")!;this.collectionRelations=values.get("collectionRelations")!;this.collectionMemberships=values.get("collectionMemberships")!;this.collectionAssignments=values.get("collectionAssignments")!;this.collectionScope=values.get("collectionScope")!;this.statementScope=values.get("statementScope")!;this.annotationScope=values.get("annotationScope")!;this.nalRevisionIncrement=values.get("nalRevisionIncrement")!;this.collectionRevisionIncrement=values.get("collectionRevisionIncrement")!;this.statementRelationKind=values.get("statementRelationKind")!;this.statementInsert=values.get("statementInsert")!;this.copyMemberships=values.get("copyMemberships")!;this.copyAssignments=values.get("copyAssignments")!;this.nalTarget=values.get("nalTarget")!;this.insertAnnotation=values.get("insertAnnotation")!;this.nalAnnotationNotes=values.get("nalAnnotationNotes")!;}
 static async load(catalog:RuntimePluginCatalog,package_:RuntimePluginPackage){const values=new Map<string,AcceptedDataResource>();for(const spec of SPECS)values.set(spec.field,await AcceptedDataResource.load(catalog,package_,'literature_library',spec.path,{id:spec.id,version:1,sha256:spec.sha256,access:spec.access,parameters:[...spec.parameters],columns:[...spec.columns]}));return new InnerMergeResources(values);}
 clone(){return new InnerMergeResources(new Map([["collectionRevision",this.collectionRevision.clone()],["collectionCollections",this.collectionCollections.clone()],["collectionTypes",this.collectionTypes.clone()],["collectionRelations",this.collectionRelations.clone()],["collectionMemberships",this.collectionMemberships.clone()],["collectionAssignments",this.collectionAssignments.clone()],["collectionScope",this.collectionScope.clone()],["statementScope",this.statementScope.clone()],["annotationScope",this.annotationScope.clone()],["nalRevisionIncrement",this.nalRevisionIncrement.clone()],["collectionRevisionIncrement",this.collectionRevisionIncrement.clone()],["statementRelationKind",this.statementRelationKind.clone()],["statementInsert",this.statementInsert.clone()],["copyMemberships",this.copyMemberships.clone()],["copyAssignments",this.copyAssignments.clone()],["nalTarget",this.nalTarget.clone()],["insertAnnotation",this.insertAnnotation.clone()],["nalAnnotationNotes",this.nalAnnotationNotes.clone()]]));}
}
