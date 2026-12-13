import fs from 'fs';
import path from 'path';
import { randomBytes } from 'crypto';

const directory = path.resolve(__dirname, '../../.local');
fs.mkdirSync(directory, { recursive: true });
const file = path.join(directory, 'production-security.env');
try {
    fs.writeFileSync(file, `SYNC_API_TOKEN=${randomBytes(32).toString('hex')}\nCRON_API_TOKEN=${randomBytes(32).toString('hex')}\n`, { flag: 'wx', mode: 0o600 });
    console.log('Created .local/production-security.env; keep private and copy values into the production backend environment.');
} catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') console.log('Private key file already exists; no keys were overwritten.');
    else throw error;
}
