import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import type { Server } from 'node:http';
import router from '../src/routes/analytics';
import db from '../src/config/db';

let server: Server;
let base: string;
const originalQuery = db.query;
before(async () => {
    const app = express();
    app.use('/analytics', router);
    server = await new Promise<Server>(resolve => { const listener = app.listen(0, '127.0.0.1', () => resolve(listener)); });
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    base = `http://127.0.0.1:${address.port}/analytics`;
});
after(async () => {
    db.query = originalQuery;
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
});

test('invalid periods and calendar dates are rejected before querying the database', async () => {
    db.query = async () => { throw new Error('Database should not be called'); };
    for (const path of ['/overview/demo?days=0', '/overview/demo?days=30x', '/growth/demo?days=0', '/growth/demo?days=30x', '/channel/demo?days=366', '/calendar/demo?month=13', '/calendar/demo?year=1.5']) {
        const response = await fetch(base + path);
        assert.equal(response.status, 400, path);
    }
});

test('growth returns 404 for an unknown channel', async () => {
    db.query = (async () => ({ rows: [] })) as typeof db.query;
    assert.equal((await fetch(base + '/growth/missing')).status, 404);
});

test('best-time recommendation is an observed pair rather than independent day/hour winners', async () => {
    const responses = [
        [{ id: 1 }],
        [{ day_index: 1, video_count: 5, avg_views: 10000, avg_likes: 0, avg_engagement: 1 }],
        [{ hour_index: 18, video_count: 5, avg_views: 10000, avg_likes: 0, avg_engagement: 1 }],
        [{ day_index: 5, hour_index: 20, video_count: 2, avg_views: 20000, avg_engagement: 3 }],
    ];
    db.query = (async () => ({ rows: responses.shift() ?? [] })) as typeof db.query;
    const response = await fetch(base + '/best-time/demo');
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.data.recommendation.bestDay, 'วันศุกร์');
    assert.equal(body.data.recommendation.bestHour, '20:00');
    assert.equal(body.data.recommendation.videoCount, 2);
});

test('best-time has no invented recommendation when the channel has no posts', async () => {
    let calls = 0;
    db.query = (async () => ({ rows: calls++ === 0 ? [{ id: 1 }] : [] })) as typeof db.query;
    const body = await (await fetch(base + '/best-time/demo')).json();
    assert.equal(body.data.recommendation, null);
});
