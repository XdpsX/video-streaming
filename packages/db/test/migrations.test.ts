import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { migrateLatest, type Database } from '../src/index.js';
import { createIsolatedDatabase } from './isolated-database.js';

const domainTables = [
  'videos',
  'upload_sessions',
  'upload_parts',
  'jobs',
  'processing_attempts',
  'capacity_tokens',
  'execution_slots',
  'idempotency_records',
];
const cyclicForeignKeys = ['jobs_current_attempt_fk', 'videos_published_attempt_fk'];
const migrationConfig = {
  directory: fileURLToPath(new URL('../migrations', import.meta.url)),
  loadExtensions: ['.mjs'],
  extension: 'mjs',
  tableName: 'knex_migrations',
};

let database: Database;
let dispose: (() => Promise<void>) | undefined;
let schemaName: string;

before(async () => {
  const isolated = await createIsolatedDatabase();
  database = isolated.database;
  dispose = isolated.dispose;
  const result = await database.raw("SELECT current_schema() AS schema_name, array_to_string(current_schemas(false), ',') AS schemas");
  schemaName = result.rows[0]?.schema_name;
  assert.ok(schemaName);
  assert.equal(result.rows[0]?.schemas, schemaName, 'test connections must not include public or another schema');
});

after(async () => {
  await dispose?.();
});

async function assertDomainTablesExist(): Promise<void> {
  const rows = await database('information_schema.tables')
    .select('table_name')
    .where({ table_schema: schemaName })
    .whereIn('table_name', domainTables)
    .orderBy('table_name');
  assert.deepEqual(rows.map((row) => row.table_name), [...domainTables].sort());
}

async function assertCyclicForeignKeysExist(): Promise<void> {
  const result = await database('pg_constraint as c')
    .join('pg_class as r', 'r.oid', 'c.conrelid')
    .join('pg_namespace as n', 'n.oid', 'r.relnamespace')
    .select('c.conname')
    .where('n.nspname', schemaName)
    .whereIn('c.conname', cyclicForeignKeys)
    .orderBy('c.conname');
  assert.deepEqual(result.map((row) => row.conname), [...cyclicForeignKeys].sort());
}

test('schema can migrate up, roll back and migrate up again', async () => {
  const appliedFirst = await migrateLatest(database);
  assert.deepEqual(appliedFirst.map((entry) => entry.split(':').at(-1)), ['001_initial_schema.mjs', '002_upload_recovery.mjs', '003_upload_expiration.mjs']);
  await assertDomainTablesExist();
  await assertCyclicForeignKeysExist();
  assert.equal(await database('capacity_tokens').whereNull('holder_id').count('* as count').first().then((row) => Number(row?.count)), 5);
  const idleSlot = await database('execution_slots').where({ slot_number: 1 }).first();
  assert.equal(idleSlot?.job_id, null);
  assert.equal(idleSlot?.owner_token, null);
  assert.equal(idleSlot?.lease_until, null);

  const [, rolledBack] = await database.migrate.rollback(migrationConfig, true);
  assert.deepEqual(rolledBack, ['003_upload_expiration.mjs', '002_upload_recovery.mjs', '001_initial_schema.mjs']);
  const remainingTables = await database('information_schema.tables')
    .select('table_name')
    .where({ table_schema: schemaName })
    .whereIn('table_name', domainTables);
  assert.deepEqual(remainingTables, []);
  assert.equal(await database('knex_migrations').count('* as count').first().then((row) => Number(row?.count)), 0);

  const appliedSecond = await migrateLatest(database);
  assert.deepEqual(appliedSecond.map((entry) => entry.split(':').at(-1)), ['001_initial_schema.mjs', '002_upload_recovery.mjs', '003_upload_expiration.mjs']);
  await assertDomainTablesExist();
  await assertCyclicForeignKeysExist();
  assert.equal(await database('capacity_tokens').whereNull('holder_id').count('* as count').first().then((row) => Number(row?.count)), 5);
  const reseededSlot = await database('execution_slots').where({ slot_number: 1 }).first();
  assert.equal(reseededSlot?.job_id, null);
  assert.equal(reseededSlot?.owner_token, null);
  assert.equal(reseededSlot?.lease_until, null);
});
