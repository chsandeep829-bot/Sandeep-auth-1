import { createClient, type Client, type InArgs, type Transaction } from '@libsql/client';

let sharedClient: Client | null = null;

export type DbExecutor = Client | Transaction;

export function getDb(customUrl?: string): Client {
  if (customUrl) {
    return createClient({
      url: customUrl,
      authToken: process.env.TURSO_AUTH_TOKEN || undefined,
    });
  }
  if (!sharedClient) {
    const url = process.env.TURSO_DATABASE_URL?.trim() || 'file:sandeep-auth.db';
    const authToken = process.env.TURSO_AUTH_TOKEN?.trim() || undefined;
    sharedClient = createClient({ url, authToken });
  }
  return sharedClient;
}

export async function withTransaction<T>(
  db: Client,
  fn: (tx: Transaction) => Promise<T>
): Promise<T> {
  const tx = await db.transaction('write');
  try {
    const result = await fn(tx);
    await tx.commit();
    return result;
  } catch (err) {
    await tx.rollback().catch(() => {});
    throw err;
  }
}

export async function queryAll<T = Record<string, unknown>>(
  db: DbExecutor,
  sql: string,
  args: InArgs = []
): Promise<T[]> {
  const res = await db.execute({ sql, args });
  return res.rows as unknown as T[];
}

export async function queryOne<T = Record<string, unknown>>(
  db: DbExecutor,
  sql: string,
  args: InArgs = []
): Promise<T | null> {
  const rows = await queryAll<T>(db, sql, args);
  return rows.length > 0 ? rows[0] : null;
}

export async function executeSql(
  db: DbExecutor,
  sql: string,
  args: InArgs = []
) {
  return db.execute({ sql, args });
}
