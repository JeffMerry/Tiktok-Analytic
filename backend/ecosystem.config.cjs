const path = require('path');
const fs = require('fs');
const dotenv = require('dotenv');
const runtimeEnvironment = process.env.TIKTOK_RUNTIME_ENV_FILE || path.join(__dirname, '.env');

module.exports = {
  apps: [{
    name: 'tiktok-analytics',
    cwd: __dirname,
    script: path.join(__dirname, 'dist/app.js'),
    env: { ...dotenv.parse(fs.readFileSync(runtimeEnvironment)), NODE_ENV: 'production', TIKTOK_RUNTIME_ENV_FILE: runtimeEnvironment, RELEASE_SHA: process.env.RELEASE_SHA || '' },
  }],
};
