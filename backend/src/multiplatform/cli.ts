import path from 'path';
import { applyMigrations } from '../services/migrations';
import { openVerifiedStage } from './stagingContext';

export async function runCli(args: string[], root = path.resolve(__dirname, '../../..'), open = openVerifiedStage) {
  if (args.length !== 1 || !['status', 'stage-migrate'].includes(args[0])) throw new Error('Usage: multiplatform status|stage-migrate');
  const stage = await open(root);
  try {
    const applied = args[0] === 'stage-migrate' ? await applyMigrations(stage.query) : undefined;
    const report = { ...stage.identity, ...(applied ? { applied } : {}) };
    console.log(JSON.stringify(report));
    return report;
  } finally { await stage.close(); }
}

if (require.main === module) runCli(process.argv.slice(2)).catch(() => {
  console.error('Multiplatform command failed; verify command and local staging artifacts');
  process.exitCode = 1;
});
