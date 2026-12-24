import db, {type DatabaseQuery} from './config/db';

export async function checkSyncSchema(query: DatabaseQuery = db.query) {
    const result = await query(`SELECT to_regclass('social.sync_runs') AS runs, to_regclass('social.sync_state') AS state, to_regclass('public.api_rate_limits') AS rates, to_regclass('social.creators') AS creators`);
    if (!result.rows[0]?.runs || !result.rows[0]?.state || !result.rows[0]?.rates || !result.rows[0]?.creators) throw new Error('Sync schema missing. Back up the database and run npm run migrate before starting this version.');
}

if (require.main === module) {
    checkSyncSchema().then(() => process.exit(0)).catch(() => {
        console.error('Sync schema missing or unavailable. Back up the database and run npm run migrate before deploying.');
        process.exit(1);
    });
}
