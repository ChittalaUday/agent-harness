import { execFile } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { env } from 'node:process';
import { tool, jsonSchema } from 'ai';

export const databases: Record<string, string> = Object.fromEntries(
  Object.entries(env).filter(([k, v]) => k.startsWith('DB_') && v).map(([k, v]) => [k.slice(3).toLowerCase(), v as string]),
);

const READ_QUERY = /^\s*(select|with|explain|show|values|table|describe|desc|pragma\s+(table_info|table_list|index_list|index_info|foreign_key_list))\b/i;

export const isRead = (query: string) => { const q = query.trim().replace(/;\s*$/, ''); return READ_QUERY.test(q) && !q.includes(';'); };

function postgres(url: string, query: string, readOnly: boolean): Promise<string> {
  return new Promise((done) => {
    execFile('psql', [url, '-X', '--csv', '-v', 'ON_ERROR_STOP=1', '-c', query], {
      env: { ...env, PGOPTIONS: `${readOnly ? '-c default_transaction_read_only=on ' : ''}-c statement_timeout=60000` },
      timeout: 120_000,
      maxBuffer: 50 * 1024 * 1024,
    }, (err, stdout, stderr) => done(err ? `error: ${(stderr || err.message).replace(url, '<db>')}` : stdout || '(no rows)'));
  });
}

function sqlite(path: string, query: string, readOnly: boolean): string {
  const db = new DatabaseSync(path, { readOnly });
  try {
    if (!readOnly) { db.exec(query); return 'ok'; }
    const rows = db.prepare(query).all();
    return rows.length ? rows.map((r) => JSON.stringify(r)).join('\n') : '(no rows)';
  } finally {
    db.close();
  }
}

export const sqlTools = Object.keys(databases).length ? {
  sql_query: tool({
    description: `Run SQL against a configured database: ${Object.keys(databases).join(', ')}. ` +
      'A single SELECT / WITH / EXPLAIN / SHOW / schema PRAGMA runs read-only without approval. Anything else (INSERT, UPDATE, DELETE, DDL, several statements) is a write and is checked before it runs. ' +
      'Explore schema first (information_schema / sqlite_master) and always LIMIT large results.',
    inputSchema: jsonSchema<{ database: string; query: string }>({
      type: 'object',
      properties: { database: { type: 'string', enum: Object.keys(databases) }, query: { type: 'string' } },
      required: ['database', 'query'],
      additionalProperties: false,
    }),
    execute: async ({ database, query }) => {
      const url = databases[database];
      if (!url) return `error: unknown database ${database}`;
      const statement = query.trim().replace(/;\s*$/, '');
      const readOnly = isRead(statement);
      if (/^postgres(ql)?:\/\//.test(url)) return postgres(url, statement, readOnly);
      if (/^(sqlite:|file:)|\.(db|sqlite3?)$/.test(url)) {
        try { return sqlite(url.replace(/^(sqlite|file):(\/\/)?/, ''), statement, readOnly); } catch (err) { return `error: ${(err as Error).message}`; }
      }
      return `error: unsupported database URL scheme for ${database} (postgres and sqlite are supported)`;
    },
  }),
} : {};
