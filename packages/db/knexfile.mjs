import process from 'node:process';

const connection = process.env.DB_HOST_URL ?? process.env.DATABASE_URL;

if (!connection) {
  throw new Error('Set DB_HOST_URL or DATABASE_URL before running database migrations.');
}

export default {
  client: 'pg',
  connection: {
    connectionString: connection,
    connectionTimeoutMillis: 3_000,
  },
  pool: { min: 0, max: 5 },
  migrations: {
    directory: './migrations',
    loadExtensions: ['.mjs'],
    extension: 'mjs',
    tableName: 'knex_migrations',
  },
};
