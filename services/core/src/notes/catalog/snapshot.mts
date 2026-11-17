// Explicit owner for the original returned rusqlite Transaction (always Deferred).
import type {Connection} from '../../storage/connection.mts';
export class CatalogSnapshot implements AsyncDisposable {
  #finished = false;
  private constructor(readonly connection: Connection) {}
  static async begin(connection: Connection): Promise<CatalogSnapshot> {await connection.exec('BEGIN DEFERRED'); return new CatalogSnapshot(connection);}
  async commit(): Promise<void> {if (this.#finished) throw new Error('catalog transaction already completed'); await this.connection.exec('COMMIT'); this.#finished = true;}
  async rollback(): Promise<void> {if (this.#finished) return; try {await this.connection.exec('ROLLBACK');} finally {this.#finished = true;}}
  async [Symbol.asyncDispose](): Promise<void> {if (!this.#finished) await this.rollback();}
}
