// Original fixed resource grants, mechanically transferred from literature_duplicate_merge/resources/outer.rs at c54f796.
import type {RuntimePluginCatalog,RuntimePluginPackage} from '../../index.mts';
import {AcceptedDataResource} from '../../data.mts';
const SPECS=[
  {
    "field": "header",
    "path": "data/duplicate-merge-outer-header.v1.sql",
    "id": "literature.duplicate-merge.outer.header",
    "sha256": "c1d3c77f8ba26da7ccb49aa491f9e07bf39613a4a5abd11e511ddb20465678c2",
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
    "field": "archivedAt",
    "path": "data/duplicate-merge-outer-archived-at.v1.sql",
    "id": "literature.duplicate-merge.outer.archived-at",
    "sha256": "384cac10da083a7be760e01945138b382bd06190bb22a80334a88d32b6da679d",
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
      }
    ]
  },
  {
    "field": "attachments",
    "path": "data/duplicate-merge-outer-attachments.v1.sql",
    "id": "literature.duplicate-merge.outer.attachments",
    "sha256": "9dc7c56b91b43bce7e9ad728210b8909bc61246fbec996f7de4d3a2dfb40fed8",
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
    "field": "identifiers",
    "path": "data/duplicate-merge-outer-identifiers.v1.sql",
    "id": "literature.duplicate-merge.outer.identifiers",
    "sha256": "c4178203cbbf67d65063994f05b8c822c9ef4f2b734ed57d64ef31ac7c9de71d",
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
    "field": "anchors",
    "path": "data/duplicate-merge-outer-anchors.v1.sql",
    "id": "literature.duplicate-merge.outer.anchors",
    "sha256": "99390ecae8320067f3897ba30680864d151fb1e2567f12a48a62a0163edd075b",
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
    "field": "addedProjects",
    "path": "data/duplicate-merge-outer-added-projects.v1.sql",
    "id": "literature.duplicate-merge.outer.added-projects",
    "sha256": "c6ad55903b384e754dca065fd6d6f5113f625fb355f918c10e94926f54745d2e",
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
    "field": "addedTags",
    "path": "data/duplicate-merge-outer-added-tags.v1.sql",
    "id": "literature.duplicate-merge.outer.added-tags",
    "sha256": "5e8b9f30211b00befe70cbeed47f436795740ba4942118147c09b611d5af037a",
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
    "field": "addedProvenance",
    "path": "data/duplicate-merge-outer-added-provenance.v1.sql",
    "id": "literature.duplicate-merge.outer.added-provenance",
    "sha256": "944d0d4799a93a9fe292fdf42dc5056b36a30291ba3423dd6d6c0a984570fbed",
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
    "field": "insertProject",
    "path": "data/duplicate-merge-outer-insert-project.v1.sql",
    "id": "literature.duplicate-merge.outer.insert-project",
    "sha256": "c46b25392d430a2a8fc1e6fbdc98cbf85d552d2e46174c2ca59390fcee3b5d95",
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
    "field": "insertTag",
    "path": "data/duplicate-merge-outer-insert-tag.v1.sql",
    "id": "literature.duplicate-merge.outer.insert-tag",
    "sha256": "4c1a66671d9febd848e1b216c66d4323c6b69a66a357ec2062b46c90dd6df761",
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
    "field": "insertProvenance",
    "path": "data/duplicate-merge-outer-insert-provenance.v1.sql",
    "id": "literature.duplicate-merge.outer.insert-provenance",
    "sha256": "758405c52973b9819f00268f7fa4cc2e94153aee08172c822dfb1c1f6d97e802",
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
    "field": "moveReadingStates",
    "path": "data/duplicate-merge-outer-move-reading-states.v1.sql",
    "id": "literature.duplicate-merge.outer.move-reading-states",
    "sha256": "f2b8fb247fbc265bb1c7139b9dd22049c200537b9b86a85a6783e70fdb948ed6",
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
    "field": "moveAttachments",
    "path": "data/duplicate-merge-outer-move-attachments.v1.sql",
    "id": "literature.duplicate-merge.outer.move-attachments",
    "sha256": "64aa3a92cc14970e6a1e15933491e41ada702aa73e537177253dfb294e7802c1",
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
    "field": "moveIdentifiers",
    "path": "data/duplicate-merge-outer-move-identifiers.v1.sql",
    "id": "literature.duplicate-merge.outer.move-identifiers",
    "sha256": "e86fcdf80a4869422e5afe766cac2af66d5b4f0aaabb4986a213fa3eedf31b77",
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
    "field": "moveAnchors",
    "path": "data/duplicate-merge-outer-move-anchors.v1.sql",
    "id": "literature.duplicate-merge.outer.move-anchors",
    "sha256": "587d223aeb242cd56124b12c9daabf213964d973af5f1dc485b1fd88be54ba3a",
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
    "field": "moveReadingSources",
    "path": "data/duplicate-merge-outer-move-reading-sources.v1.sql",
    "id": "literature.duplicate-merge.outer.move-reading-sources",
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
    "field": "archiveSource",
    "path": "data/duplicate-merge-outer-archive-source.v1.sql",
    "id": "literature.duplicate-merge.outer.archive-source",
    "sha256": "0f84025406abbf79a590f10e197800ffe7de2e918e65d9eec6f8c9e4359d7eb5",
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
    "field": "markCandidate",
    "path": "data/duplicate-merge-outer-mark-candidate.v1.sql",
    "id": "literature.duplicate-merge.outer.mark-candidate",
    "sha256": "10e06ff343cf6d941041a1dc532bccf3caf124a3c20bb986a0953c1c4b693941",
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
    "field": "titles",
    "path": "data/duplicate-merge-outer-titles.v1.sql",
    "id": "literature.duplicate-merge.outer.titles",
    "sha256": "11302a18f3bef22364dc2a182cad24c7aedf01032f210ca683a452d4acac4332",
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
    "field": "timestamp",
    "path": "data/duplicate-merge-outer-timestamp.v1.sql",
    "id": "literature.duplicate-merge.outer.timestamp",
    "sha256": "d3dc28e1b112e68a935a0b4dfaae226af8e5dc70634c4b4255d72d22ac4a7338",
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
    "field": "historyInsert",
    "path": "data/duplicate-merge-outer-history-insert.v1.sql",
    "id": "literature.duplicate-merge.outer.history-insert",
    "sha256": "69883e209e0eae9576bcfed1271fab835dc98c449fd89aec07f77117726d221f",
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
      },
      {
        "dataType": "text",
        "nullable": false
      }
    ],
    "columns": []
  }
] as const;
export class OuterMergeResources{
 readonly header:AcceptedDataResource;
 readonly archivedAt:AcceptedDataResource;
 readonly attachments:AcceptedDataResource;
 readonly identifiers:AcceptedDataResource;
 readonly anchors:AcceptedDataResource;
 readonly addedProjects:AcceptedDataResource;
 readonly addedTags:AcceptedDataResource;
 readonly addedProvenance:AcceptedDataResource;
 readonly insertProject:AcceptedDataResource;
 readonly insertTag:AcceptedDataResource;
 readonly insertProvenance:AcceptedDataResource;
 readonly moveReadingStates:AcceptedDataResource;
 readonly moveAttachments:AcceptedDataResource;
 readonly moveIdentifiers:AcceptedDataResource;
 readonly moveAnchors:AcceptedDataResource;
 readonly moveReadingSources:AcceptedDataResource;
 readonly archiveSource:AcceptedDataResource;
 readonly markCandidate:AcceptedDataResource;
 readonly searchDelete:AcceptedDataResource;
 readonly searchInsert:AcceptedDataResource;
 readonly titles:AcceptedDataResource;
 readonly timestamp:AcceptedDataResource;
 readonly historyInsert:AcceptedDataResource;
 private constructor(values:ReadonlyMap<string,AcceptedDataResource>){this.header=values.get("header")!;this.archivedAt=values.get("archivedAt")!;this.attachments=values.get("attachments")!;this.identifiers=values.get("identifiers")!;this.anchors=values.get("anchors")!;this.addedProjects=values.get("addedProjects")!;this.addedTags=values.get("addedTags")!;this.addedProvenance=values.get("addedProvenance")!;this.insertProject=values.get("insertProject")!;this.insertTag=values.get("insertTag")!;this.insertProvenance=values.get("insertProvenance")!;this.moveReadingStates=values.get("moveReadingStates")!;this.moveAttachments=values.get("moveAttachments")!;this.moveIdentifiers=values.get("moveIdentifiers")!;this.moveAnchors=values.get("moveAnchors")!;this.moveReadingSources=values.get("moveReadingSources")!;this.archiveSource=values.get("archiveSource")!;this.markCandidate=values.get("markCandidate")!;this.searchDelete=values.get("searchDelete")!;this.searchInsert=values.get("searchInsert")!;this.titles=values.get("titles")!;this.timestamp=values.get("timestamp")!;this.historyInsert=values.get("historyInsert")!;}
 static async load(catalog:RuntimePluginCatalog,package_:RuntimePluginPackage){const values=new Map<string,AcceptedDataResource>();for(const spec of SPECS)values.set(spec.field,await AcceptedDataResource.load(catalog,package_,'literature_library',spec.path,{id:spec.id,version:1,sha256:spec.sha256,access:spec.access,parameters:[...spec.parameters],columns:[...spec.columns]}));return new OuterMergeResources(values);}
 clone(){return new OuterMergeResources(new Map([["header",this.header.clone()],["archivedAt",this.archivedAt.clone()],["attachments",this.attachments.clone()],["identifiers",this.identifiers.clone()],["anchors",this.anchors.clone()],["addedProjects",this.addedProjects.clone()],["addedTags",this.addedTags.clone()],["addedProvenance",this.addedProvenance.clone()],["insertProject",this.insertProject.clone()],["insertTag",this.insertTag.clone()],["insertProvenance",this.insertProvenance.clone()],["moveReadingStates",this.moveReadingStates.clone()],["moveAttachments",this.moveAttachments.clone()],["moveIdentifiers",this.moveIdentifiers.clone()],["moveAnchors",this.moveAnchors.clone()],["moveReadingSources",this.moveReadingSources.clone()],["archiveSource",this.archiveSource.clone()],["markCandidate",this.markCandidate.clone()],["searchDelete",this.searchDelete.clone()],["searchInsert",this.searchInsert.clone()],["titles",this.titles.clone()],["timestamp",this.timestamp.clone()],["historyInsert",this.historyInsert.clone()]]));}
}
