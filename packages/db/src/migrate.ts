import { readFile, readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { connectDatabase } from './index.js';
import { applyMigrations } from './migrations.js';
if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');
const { client } = connectDatabase(process.env.DATABASE_URL);
try {
  const directory = fileURLToPath(new URL('../migrations/', import.meta.url));
  const names = (await readdir(directory)).filter((file) => file.endsWith('.sql')).sort();
  const files = await Promise.all(
    names.map(async (name) => ({ name, sql: await readFile(`${directory}/${name}`, 'utf8') })),
  );
  const db = await client.reserve();
  try {
    await applyMigrations(db, files);
  } finally {
    await db`select pg_advisory_unlock_all()`;
    db.release();
  }
} finally {
  await client.end();
}
