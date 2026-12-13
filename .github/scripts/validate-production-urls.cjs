const api = process.env.PRODUCTION_API_URL;
const frontend = process.env.PRODUCTION_FRONTEND_ORIGIN;
for (const [name, value] of Object.entries({ PRODUCTION_API_URL: api, PRODUCTION_FRONTEND_ORIGIN: frontend })) {
  if (!value) throw new Error(`Set the GitHub repository variable ${name} before deploying`);
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.hash || url.search || url.port
    || !/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+(?:[a-z]{2,}|xn--[a-z0-9-]+)$/.test(url.hostname)
    || /(?:^|\.)(?:localhost|local|internal|test|invalid)$/.test(url.hostname) || /^[\d.[\]:]+$/.test(url.hostname)
    || /(?:^|\.)example\.(?:com|org|net)$/.test(url.hostname)) throw new Error(`${name} must use a public HTTPS address`);
  if (name === 'PRODUCTION_API_URL' && !/^\/api\/?$/.test(url.pathname)) throw new Error('PRODUCTION_API_URL must end in /api');
  if (name === 'PRODUCTION_FRONTEND_ORIGIN' && url.pathname !== '/') throw new Error('PRODUCTION_FRONTEND_ORIGIN must be an origin without a path');
}
console.log('Production public URLs validated');
