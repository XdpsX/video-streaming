export async function up(knex) {
  await knex.raw(`
    ALTER TABLE upload_sessions
      ADD COLUMN upload_rights_until timestamptz,
      ADD COLUMN expiration_phase text CHECK (
        expiration_phase IS NULL OR expiration_phase IN ('ABORTING_UPLOADS', 'UPLOADS_REVOKED', 'SOURCE_CLEANED')
      );
    CREATE INDEX upload_sessions_expiring_idx
      ON upload_sessions (operation_lease_until, updated_at, id)
      WHERE state = 'EXPIRING';
  `);
}

export async function down(knex) {
  await knex.raw(`
    DROP INDEX IF EXISTS upload_sessions_expiring_idx;
    ALTER TABLE upload_sessions
      DROP COLUMN IF EXISTS expiration_phase,
      DROP COLUMN IF EXISTS upload_rights_until;
  `);
}
