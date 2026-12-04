import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import * as schema from './schema';

const connectionString = process.env.DATABASE_URL;
if (!connectionString) throw new Error('DATABASE_URL is not set');

// `prepare: false` is required by Supabase's transaction-mode pooler, which
// hands a different backend to each statement and so cannot keep a prepared
// statement around.
//
// `max: 1` is about serverless. Each Vercel function instance gets its own
// module scope and so its own pool, and instances scale out independently —
// a default pool of ten per instance multiplies by however many are warm and
// exhausts the pooler's client limit under load, which surfaces as
// "remaining connection slots are reserved" rather than anything that points
// at the cause. One connection per instance is the right shape when the
// instance only ever serves one request at a time.
const client = postgres(connectionString, { prepare: false, max: 1 });
export const db = drizzle(client, { schema });