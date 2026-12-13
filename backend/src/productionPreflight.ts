import dotenv from 'dotenv';
import db, { DatabaseQuery } from './config/db';
import { validateProductionConfig } from './services/productionConfig';
import { checkSyncSchema } from './checkSyncSchema';
import fs from 'fs';
import path from 'path';
import { createHash } from 'crypto';

dotenv.config({ quiet: true });

export async function productionPreflight(env = process.env, query: DatabaseQuery = db.query) {
    const config = validateProductionConfig(env);
    if (env.EXPECTED_PUBLIC_API_URL && config.publicApiUrl !== env.EXPECTED_PUBLIC_API_URL.replace(/\/$/, '')) throw new Error('Invalid PUBLIC_API_URL: server and GitHub deployment configuration differ');
    if (env.EXPECTED_FRONTEND_ORIGIN && !config.allowedOrigins.includes(new URL(env.EXPECTED_FRONTEND_ORIGIN).origin)) throw new Error('Invalid ALLOWED_ORIGINS: production frontend is missing');
    await checkSyncSchema(query as typeof db.query);
    const ledger = await query<{ version: string; checksum: string }>('SELECT version,checksum FROM app_schema_migrations');
    const directory = path.resolve(__dirname, '../supabase/migrations');
    for (const file of fs.readdirSync(directory).filter(file => file >= '20261213000000_' && file.endsWith('.sql'))) {
        const checksum = createHash('sha256').update(fs.readFileSync(path.join(directory, file), 'utf8').replace(/\r\n/g, '\n')).digest('hex');
        if (!ledger.rows.some(row => row.version === file && row.checksum === checksum)) throw new Error(`Production migration missing or changed: ${file}`);
    }
    return config;
}

if (require.main === module) productionPreflight().then(config => {
    console.log(JSON.stringify({ ready: true, ...config }));
    process.exit(0);
}).catch(error => {
    console.error(error instanceof Error && /^(Missing |Invalid |Production migration|SYNC_API_TOKEN|External scheduling|PUBLIC_API_URL|Production rate|Sync schema)/.test(error.message)
        ? error.message : 'Production preflight failed. Check connectivity and migrations.');
    process.exit(1);
});
