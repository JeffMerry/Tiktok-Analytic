import dotenv from 'dotenv';

dotenv.config({ quiet: true });

import { assignAccount } from './services/creators';

/** npm run account:assign -- <creator-slug> <platform> <handle> [creator name, when new] */
async function main() {
    const [slug, platform, handle, name] = process.argv.slice(2);
    if (!slug || !platform || !handle) throw new Error('Usage: npm run account:assign -- <creator-slug> <platform> <handle> [creator name, when new]');
    const { default: db } = await import('./config/db');
    const result = await db.transaction(query => assignAccount(query, { slug, platform, handle, name }));
    console.log(`[Creator] ${result.platform}/${result.handle} (${result.displayName ?? 'no name yet'}) now belongs to ${result.creator}`);
}

main().then(() => process.exit(0)).catch(error => {
    console.error(`[Creator] ${error instanceof Error ? error.message : 'failed'}`);
    process.exit(1);
});
