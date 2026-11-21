// Original literature_context/specs.rs; exact resource ordinals, grant metadata and loading order.
import type {DataField} from '@research-assistant/workbench-backend-sdk/data';
import {field, type ColumnCodec} from '../../data-interface/plugin-resources.mts';
import type {RuntimePluginCatalog, RuntimePluginPackage} from '../index.mts';
import {AcceptedDataResource} from '../data.mts';
export const Resource = {
  "AttachmentsPaperExists": 0,
  "AttachmentsAll": 1,
  "AttachmentsExact": 2,
  "SnapshotLoadHeader": 3,
  "SnapshotLoadAttachments": 4,
  "SnapshotLoadItems": 5,
  "SnapshotPersistFindHash": 6,
  "SnapshotMembership": 7,
  "SnapshotItemGeometry": 8,
  "SnapshotRepairDeleteItems": 9,
  "SnapshotRepairDeleteAttachments": 10,
  "SnapshotRepairDeleteHeader": 11,
  "SnapshotPersistInsertHeader": 12,
  "SnapshotPersistInsertAttachment": 13,
  "SnapshotPersistInsertItem": 14
} as const;
export type Resource = (typeof Resource)[keyof typeof Resource];
interface Spec {readonly name: string; readonly sha: string; readonly parameters: readonly DataField[]; readonly codecs: readonly ColumnCodec[]; readonly write: boolean}
export const SPECS: readonly Spec[] = [
  {
    "name": "attachments-paper-exists",
    "sha": "0d11774cf214b7a223310792c915b535f5fcda72d3f795a9526bd915174b3edf",
    "parameters": [
      {
        "dataType": "text",
        "nullable": false
      }
    ],
    "codecs": [
      "Bool"
    ],
    "write": false
  },
  {
    "name": "attachments-all",
    "sha": "92f40882515e701625d31078c13439982c879162561faa8b1a14df3833e6bd50",
    "parameters": [
      {
        "dataType": "text",
        "nullable": false
      }
    ],
    "codecs": [
      "String",
      "String",
      "String"
    ],
    "write": false
  },
  {
    "name": "attachments-exact",
    "sha": "db3d31b54f18d626af0a41300080a279dfa627a028a332d77db4833c0010501c",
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
    "codecs": [
      "String",
      "String",
      "String"
    ],
    "write": false
  },
  {
    "name": "snapshot-load-header",
    "sha": "89c66d6d96446fa73d1d131a4a9c6f200507d394ec7fd1b675f3ccfbb5cca1d3",
    "parameters": [
      {
        "dataType": "text",
        "nullable": false
      }
    ],
    "codecs": [
      "String",
      "String",
      "String",
      "I64",
      "String"
    ],
    "write": false
  },
  {
    "name": "snapshot-load-attachments",
    "sha": "b2c9f32eb2e6648463a3759dc5d0825dec0f36d5942a9a684f32620babfded1d",
    "parameters": [
      {
        "dataType": "text",
        "nullable": false
      }
    ],
    "codecs": [
      "String",
      "String",
      "String",
      "I64"
    ],
    "write": false
  },
  {
    "name": "snapshot-load-items",
    "sha": "4763cfa6778a79d1c1043892e136e0b63e327605ae3d65f09dca682cd2f11446",
    "parameters": [
      {
        "dataType": "text",
        "nullable": false
      }
    ],
    "codecs": [
      "String",
      "String",
      "String",
      "String",
      "String",
      "String",
      "OptionalString",
      "OptionalI64",
      "String",
      "OptionalString",
      "OptionalString",
      "OptionalString",
      "OptionalString",
      "OptionalString"
    ],
    "write": false
  },
  {
    "name": "snapshot-persist-find-hash",
    "sha": "c021b0efb0880ed343e54910b95f07bcd7a3cb20847c585ddaa594abf9c5db2d",
    "parameters": [
      {
        "dataType": "text",
        "nullable": false
      }
    ],
    "codecs": [
      "String"
    ],
    "write": false
  },
  {
    "name": "snapshot-membership",
    "sha": "1afd1b147dec7731e81deb9d5b73bb5fd0a24dad2388533ec864bc616d6cbfec",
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
    "codecs": [
      "Bool"
    ],
    "write": false
  },
  {
    "name": "snapshot-item-geometry",
    "sha": "6aac9350194c0edf4c5d1cb60b9a18be050b9845b63c10922cd6052e972808ef",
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
    "codecs": [
      "String",
      "String",
      "String",
      "String"
    ],
    "write": false
  },
  {
    "name": "snapshot-repair-delete-items",
    "sha": "8970fcf52e4e3eadf432e4c42b64665d9ea839c59dfd4c939f67b77c813acdab",
    "parameters": [
      {
        "dataType": "text",
        "nullable": false
      }
    ],
    "codecs": [],
    "write": true
  },
  {
    "name": "snapshot-repair-delete-attachments",
    "sha": "da86c8c2d617c11b1aa045bf54358c449c399ee92bac90a9dc7f4d11008e9986",
    "parameters": [
      {
        "dataType": "text",
        "nullable": false
      }
    ],
    "codecs": [],
    "write": true
  },
  {
    "name": "snapshot-repair-delete-header",
    "sha": "8ae9b8212b4ee86dc0bda394c341696eabbf76d052bc39d1fe74a61f50d57fa5",
    "parameters": [
      {
        "dataType": "text",
        "nullable": false
      }
    ],
    "codecs": [],
    "write": true
  },
  {
    "name": "snapshot-persist-insert-header",
    "sha": "8f9d17e3cb6bafac7ca3b350653f6928bc4467739654c6477757b7b31560ee20",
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
      }
    ],
    "codecs": [],
    "write": true
  },
  {
    "name": "snapshot-persist-insert-attachment",
    "sha": "bf0f9052bdc7fc234c615ac397bc495ab511cc0aa297583dc1fd4fdfa276fc62",
    "parameters": [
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
      },
      {
        "dataType": "text",
        "nullable": false
      }
    ],
    "codecs": [],
    "write": true
  },
  {
    "name": "snapshot-persist-insert-item",
    "sha": "15e1c79d0a044b72734ea1a81f8afc53fbe4704b7c499fe2505c548b629f322c",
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
      },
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
        "nullable": true
      }
    ],
    "codecs": [],
    "write": true
  }
];
export function spec(id: Resource): Spec {const value = SPECS[id]; if (value === undefined) throw new Error('fixed resource index'); return value;}
export async function load(catalog: RuntimePluginCatalog, package_: RuntimePluginPackage): Promise<AcceptedDataResource[]> {const resources: AcceptedDataResource[] = []; for (const value of SPECS) resources.push(await AcceptedDataResource.load(catalog, package_, 'literature_library', 'data/paper-context-' + value.name + '.v1.sql', {id: 'literature.paper-context.' + value.name, version: 1, sha256: value.sha, access: value.write ? 'write' : 'read', parameters: [...value.parameters], columns: value.codecs.map(field)})); return resources;}

/** Original specs.rs::name, using the same fixed resource table. */
export function name(index: number): string {const value = SPECS[index]; if (value === undefined) throw new Error('fixed resource index'); return value.name;}
