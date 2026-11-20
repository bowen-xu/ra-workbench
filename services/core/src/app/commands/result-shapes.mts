import {SerdeError, type Shape} from '@research-assistant/workbench-backend-sdk/serde';

/** Original Rust unit serializes as null; migrated void functions return undefined. */
export const unitResultShape: Shape = {kind: 'custom',
  read() {throw new SerdeError();},
  write(value) {if (value === undefined || value === null) return null; throw new SerdeError();},
};
