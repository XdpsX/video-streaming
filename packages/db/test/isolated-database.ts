import knex from 'knex';
import { randomUUID } from 'node:crypto';
import { createDatabase, type Database } from '../src/index.js';

export interface IsolatedDatabase {
  database: Database;
  schemaName: string;
  dispose(options?: { preserveSchema?: boolean }): Promise<void>;
}

export async function createIsolatedDatabase(): Promise<IsolatedDatabase> {
  const connectionString = process.env.DB_HOST_URL ?? process.env.DATABASE_URL;
  if (!connectionString) throw new Error('Set DB_HOST_URL or DATABASE_URL to the local PostgreSQL endpoint before running these tests.');

  const schemaName = `video_streaming_test_${randomUUID().replaceAll('-', '')}`;
  const admin = createDatabase(connectionString);
  let database: Database | undefined;

  try {
    await admin.raw('CREATE SCHEMA ??', [schemaName]);
    database = knex({
      client: 'pg',
      connection: {
        connectionString,
        options: `-c search_path=${schemaName}`,
        connectionTimeoutMillis: 3_000,
        query_timeout: 10_000,
      },
      pool: { min: 0, max: 5, acquireTimeoutMillis: 3_000 },
    });

    const path = await database.raw("SELECT current_schema() AS schema_name, array_to_string(current_schemas(false), ',') AS schemas");
    if (path.rows[0]?.schema_name !== schemaName || path.rows[0]?.schemas !== schemaName) {
      throw new Error('The test connection did not select only its isolated schema.');
    }

    let disposed = false;
    return {
      database,
      schemaName,
      async dispose({ preserveSchema = false } = {}) {
        if (disposed) return;
        disposed = true;
        let cleanupError: unknown;
        try {
          await database?.destroy();
        } catch (error) {
          cleanupError = error;
        }
        if (!preserveSchema) {
          try {
            await admin.raw('DROP SCHEMA IF EXISTS ?? CASCADE', [schemaName]);
          } catch (error) {
            cleanupError ??= error;
          }
        }
        try {
          await admin.destroy();
        } catch (error) {
          cleanupError ??= error;
        }
        if (cleanupError) throw cleanupError;
      },
    };
  } catch (error) {
    await database?.destroy().catch(() => undefined);
    await admin.raw('DROP SCHEMA IF EXISTS ?? CASCADE', [schemaName]).catch(() => undefined);
    await admin.destroy().catch(() => undefined);
    throw error;
  }
}
