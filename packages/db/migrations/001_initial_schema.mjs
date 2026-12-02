export async function up(knex) {
  await knex.raw(`
    CREATE TABLE videos (
      id uuid PRIMARY KEY,
      title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 120),
      state text NOT NULL CHECK (state IN ('UPLOADING', 'QUEUED', 'PROCESSING', 'READY', 'FAILED', 'EXPIRED')),
      source_key text UNIQUE,
      processing_version integer NOT NULL DEFAULT 1 CHECK (processing_version > 0),
      published_attempt_id uuid,
      published_manifest_key text,
      error_code text,
      created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      revision bigint NOT NULL DEFAULT 0 CHECK (revision >= 0)
    );

    CREATE TABLE upload_sessions (
      id uuid PRIMARY KEY,
      video_id uuid NOT NULL UNIQUE REFERENCES videos(id) ON DELETE RESTRICT,
      create_request_key text NOT NULL UNIQUE,
      state text NOT NULL CHECK (state IN ('CREATING', 'UPLOADING', 'COMPLETING', 'COMPLETED', 'EXPIRING', 'EXPIRED', 'FAILED')),
      storage_upload_id text,
      source_key text UNIQUE,
      client_filename text NOT NULL CHECK (char_length(client_filename) BETWEEN 1 AND 255),
      declared_size bigint NOT NULL CHECK (declared_size BETWEEN 1 AND 500000000),
      part_size integer NOT NULL CHECK (part_size > 0),
      identity_algorithm text NOT NULL CHECK (identity_algorithm = 'sha256'),
      identity_digest text NOT NULL CHECK (identity_digest ~ '^[0-9a-f]{64}$'),
      last_activity_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      expires_at timestamptz NOT NULL,
      operation_token uuid,
      operation_lease_until timestamptz,
      created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      revision bigint NOT NULL DEFAULT 0 CHECK (revision >= 0),
      CHECK (expires_at > created_at),
      CHECK ((operation_token IS NULL) = (operation_lease_until IS NULL))
    );

    CREATE TABLE upload_parts (
      session_id uuid NOT NULL REFERENCES upload_sessions(id) ON DELETE CASCADE,
      part_number integer NOT NULL CHECK (part_number > 0),
      etag text NOT NULL CHECK (char_length(etag) > 0),
      size bigint NOT NULL CHECK (size > 0),
      checksum_algorithm text,
      checksum text,
      confirmed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      PRIMARY KEY (session_id, part_number),
      CHECK ((checksum_algorithm IS NULL) = (checksum IS NULL))
    );

    CREATE TABLE jobs (
      id uuid PRIMARY KEY,
      video_id uuid NOT NULL REFERENCES videos(id) ON DELETE RESTRICT,
      processing_version integer NOT NULL CHECK (processing_version > 0),
      state text NOT NULL CHECK (state IN ('QUEUED', 'RUNNING', 'RETRY_WAIT', 'SUCCEEDED', 'FAILED')),
      attempt_count smallint NOT NULL DEFAULT 0 CHECK (attempt_count BETWEEN 0 AND 3),
      max_attempts smallint NOT NULL DEFAULT 3 CHECK (max_attempts BETWEEN 1 AND 3),
      next_attempt_at timestamptz,
      current_attempt_id uuid,
      owner_token uuid,
      lease_until timestamptz,
      last_error_code text,
      last_error_message text,
      created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      revision bigint NOT NULL DEFAULT 0 CHECK (revision >= 0),
      UNIQUE (video_id, processing_version),
      CHECK (attempt_count <= max_attempts),
      CHECK ((owner_token IS NULL) = (lease_until IS NULL))
    );

    CREATE TABLE processing_attempts (
      id uuid PRIMARY KEY,
      job_id uuid NOT NULL REFERENCES jobs(id) ON DELETE RESTRICT,
      attempt_number smallint NOT NULL CHECK (attempt_number BETWEEN 1 AND 3),
      state text NOT NULL CHECK (state IN ('RUNNING', 'RETRY_WAIT', 'SUCCEEDED', 'FAILED', 'ABANDONED')),
      owner_token uuid NOT NULL,
      output_prefix text,
      temp_location text,
      started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      finished_at timestamptz,
      encoder_settings jsonb,
      validation_result jsonb,
      error_code text,
      error_message text,
      UNIQUE (job_id, attempt_number),
      CHECK (finished_at IS NULL OR finished_at >= started_at)
    );

    ALTER TABLE jobs ADD CONSTRAINT jobs_current_attempt_fk
      FOREIGN KEY (current_attempt_id) REFERENCES processing_attempts(id) ON DELETE RESTRICT;
    ALTER TABLE videos ADD CONSTRAINT videos_published_attempt_fk
      FOREIGN KEY (published_attempt_id) REFERENCES processing_attempts(id) ON DELETE RESTRICT;

    CREATE TABLE capacity_tokens (
      token_number smallint PRIMARY KEY CHECK (token_number BETWEEN 1 AND 5),
      holder_type text CHECK (holder_type IN ('session', 'job')),
      holder_id uuid,
      reserved_at timestamptz,
      CHECK ((holder_type IS NULL) = (holder_id IS NULL)),
      CHECK ((holder_id IS NULL) = (reserved_at IS NULL)),
      UNIQUE (holder_type, holder_id)
    );
    INSERT INTO capacity_tokens (token_number) VALUES (1), (2), (3), (4), (5);

    CREATE TABLE execution_slots (
      slot_number smallint PRIMARY KEY CHECK (slot_number = 1),
      job_id uuid UNIQUE REFERENCES jobs(id) ON DELETE RESTRICT,
      owner_token uuid,
      lease_until timestamptz,
      updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      CHECK ((owner_token IS NULL) = (lease_until IS NULL)),
      CHECK ((job_id IS NULL) = (owner_token IS NULL))
    );
    INSERT INTO execution_slots (slot_number) VALUES (1);

    CREATE TABLE idempotency_records (
      request_key text PRIMARY KEY CHECK (char_length(request_key) BETWEEN 1 AND 200),
      request_fingerprint char(64) NOT NULL CHECK (request_fingerprint ~ '^[0-9a-f]{64}$'),
      video_id uuid REFERENCES videos(id) ON DELETE RESTRICT,
      session_id uuid UNIQUE REFERENCES upload_sessions(id) ON DELETE RESTRICT,
      created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      CHECK ((video_id IS NULL) = (session_id IS NULL))
    );

    CREATE INDEX upload_sessions_expiry_idx ON upload_sessions (expires_at)
      WHERE state IN ('CREATING', 'UPLOADING', 'COMPLETING', 'EXPIRING');
    CREATE INDEX jobs_claim_idx ON jobs (created_at, id)
      WHERE state = 'QUEUED';
    CREATE INDEX jobs_retry_idx ON jobs (next_attempt_at, created_at, id)
      WHERE state = 'RETRY_WAIT';
  `);
}

export async function down(knex) {
  await knex.raw(`
    ALTER TABLE IF EXISTS jobs DROP CONSTRAINT IF EXISTS jobs_current_attempt_fk;
    ALTER TABLE IF EXISTS videos DROP CONSTRAINT IF EXISTS videos_published_attempt_fk;
    DROP TABLE IF EXISTS idempotency_records;
    DROP TABLE IF EXISTS execution_slots;
    DROP TABLE IF EXISTS capacity_tokens;
    DROP TABLE IF EXISTS processing_attempts;
    DROP TABLE IF EXISTS jobs;
    DROP TABLE IF EXISTS upload_parts;
    DROP TABLE IF EXISTS upload_sessions;
    DROP TABLE IF EXISTS videos;
  `);
}
