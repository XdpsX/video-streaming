export async function up(knex) {
  await knex.raw(`
    CREATE INDEX upload_sessions_recovery_idx
      ON upload_sessions (operation_lease_until, updated_at, id)
      WHERE state IN ('CREATING', 'COMPLETING');
  `);
}

export async function down(knex) {
  await knex.raw('DROP INDEX IF EXISTS upload_sessions_recovery_idx;');
}
