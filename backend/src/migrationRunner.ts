import { Pool } from 'pg';
import dotenv from 'dotenv';
import { applyMigrations } from './services/migrations';

dotenv.config();

async function runMigration() {
    if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');
    const pool = new Pool({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 10000 });
    try {
        const client = await pool.connect();
        try {
            const applied = await applyMigrations(client.query.bind(client));
            for (const file of applied) console.log(`Applied ${file}`);
            console.log('Database migrations complete');
        } finally { client.release(); }
    } finally { await pool.end(); }
}

runMigration().catch(() => {
    console.error('Migration failed; transaction rolled back. Check connectivity and schema compatibility.');
    process.exitCode = 1;
});
