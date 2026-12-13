const path = require('path');
const fs = require('fs');
const dotenv = require('dotenv');

module.exports = {
  apps: [{
    name: 'tiktok-analytics',
    cwd: __dirname,
    script: path.join(__dirname, 'dist/app.js'),
    env: { ...dotenv.parse(fs.readFileSync(path.join(__dirname, '.env'))), NODE_ENV: 'production' },
  }],
};
