import test from 'node:test';
import assert from 'node:assert/strict';
import { createFixture } from './helpers/multiplatformFixture';
import { importLegacyTikTok } from '../src/multiplatform/importTikTok';
import { readV2TikTokOverview } from '../src/multiplatform/readTikTokOverview';
import { verifyLegacyTikTok, legacyFingerprints } from '../src/multiplatform/verifyTikTok';
import { getOverview } from '../src/services/overviewModel';

test('all imported rows and 7/30/90-day Overview match including gaps, corrections and intraday observations', async () => {
  const f = await createFixture();
  try {
    const before = await legacyFingerprints(f.query);
    await importLegacyTikTok(f.query, { ...f, dryRun: false, batchSize: 35 });
    assert.deepEqual(await legacyFingerprints(f.query), before);
    const mappings = await f.query(`SELECT target_id FROM analytics_v2.legacy_mappings WHERE source_instance=$1 AND entity='channels' AND legacy_id='1'`, [f.sourceInstance]);
    const now = new Date('2026-12-15T00:00:00Z');
    for (const days of [7,30,90]) {
      assert.deepEqual(await readV2TikTokOverview(f.query, mappings.rows[0].target_id, days, now),
        await getOverview('fixture', days, f.query, now));
    }
    const report = await verifyLegacyTikTok(f.query, f.sourceInstance, now);
    assert.equal(report.passed, true, JSON.stringify(report.mismatches));
    assert.equal(report.mismatches.length, 0);
    assert.ok(report.checkedRows > 300);
    await f.query(`UPDATE analytics_v2.publications SET duration_ms=duration_ms+1 WHERE external_publication_id='old'`);
    const fractional = await verifyLegacyTikTok(f.query,f.sourceInstance,now);
    assert.equal(fractional.passed,false);
    assert.ok(fractional.mismatches.some(m=>m.fields.includes('duration_ms')));
    await f.query(`UPDATE analytics_v2.publications SET duration_ms=duration_ms-1 WHERE external_publication_id='old'`);
    await f.query(`UPDATE analytics_v2.publication_observations SET likes_count=likes_count+1 WHERE id=(SELECT target_id FROM analytics_v2.legacy_mappings WHERE source_instance=$1 AND entity='video_stats' LIMIT 1)`, [f.sourceInstance]);
    const changed = await verifyLegacyTikTok(f.query, f.sourceInstance, now);
    assert.equal(changed.passed, false);
    assert.ok(changed.mismatches.some(m => m.entity==='video_stats'));
  } finally { await f.pg.close(); }
});
