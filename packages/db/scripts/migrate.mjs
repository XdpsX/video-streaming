import process from 'node:process';
import { fileURLToPath, URL } from 'node:url';
import knexFactory from 'knex';
import config from '../knexfile.mjs';

const database = knexFactory(config);

try {
  const [batch, migrations] = await database.migrate.latest({
    directory: fileURLToPath(new URL('../migrations', import.meta.url)),
    loadExtensions: ['.mjs'],
    extension: 'mjs',
    tableName: 'knex_migrations',
  });
  process.stdout.write(migrations.length === 0
    ? 'Database schema is already up to date.\n'
    : `Applied migration batch ${batch}: ${migrations.join(', ')}\n`);
} finally {
  await database.destroy();
}
