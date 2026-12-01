import { readFile } from 'node:fs/promises';
import pg from 'pg';

type LoginRole = 'app_owner' | 'app_runtime';

async function asAdmin<T>(adminUrl: string, work: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

/** Creates the database roles. Safe to run again. */
export async function bootstrap(adminUrl: string): Promise<void> {
  const sql = await readFile(new URL('../sql/bootstrap.sql', import.meta.url), 'utf8');
  await asAdmin(adminUrl, (client) => client.query(sql));
}

export async function setPassword(
  adminUrl: string,
  role: LoginRole,
  password: string,
): Promise<void> {
  if (!password) throw new Error(`a password is required for ${role}`);
  await asAdmin(adminUrl, (c) =>
    c.query(`ALTER ROLE ${c.escapeIdentifier(role)} PASSWORD ${c.escapeLiteral(password)}`),
  );
}
