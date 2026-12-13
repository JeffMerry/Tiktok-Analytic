import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canSendAdminToken } from '../../frontend/lib/admin-auth';

test('admin credentials only leave the browser over HTTPS or between local development endpoints', () => {
    assert.equal(canSendAdminToken('https://api.company.com/api', 'https://dashboard.company.com'), true);
    assert.equal(canSendAdminToken('http://localhost:5001/api', 'http://localhost:3000'), true);
    assert.equal(canSendAdminToken('http://api.company.com/api', 'https://dashboard.company.com'), false);
    assert.equal(canSendAdminToken('http://localhost:5001/api', 'https://dashboard.company.com'), false);
    assert.equal(canSendAdminToken('https://api.company.com/api', 'http://dashboard.company.com'), false);
    assert.equal(canSendAdminToken('https://user:pass@api.company.com/api', 'https://dashboard.company.com'), false);
});
