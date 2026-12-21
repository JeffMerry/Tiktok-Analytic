// Server-side transport only. Never import this module into a client component.
type Environment = Record<string, string | undefined>;
type Options = { env?: Environment; fetch?: typeof fetch };
const localHosts = new Set(["localhost", "127.0.0.1", "[::1]"]);
const queryKeys: Record<string, string[]> = {
  overview: ["days"], channel: ["days"], growth: ["days"],
  videos: ["page", "limit", "sortBy", "order", "search"],
  calendar: ["year", "month"], trends: [], "best-time": [],
  "proxy-image": ["url"], sync: [],
  "collector-accounts": ["platform"],
  "collector-publications": ["page", "limit"],
  "collector-stats": ["days"],
};
const collectorId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function unavailable(status = 503) {
  return Response.json({ status: "Error", code: "STAGING_UNAVAILABLE" }, {
    status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
  });
}
async function boundedBody(response: Response, maximum: number) {
  if (Number(response.headers.get("content-length")) > maximum) throw Error();
  if (!response.body) throw Error();
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = []; let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maximum) throw Error();
      chunks.push(value);
    }
  } finally { await reader.cancel(); }
  const body = new Uint8Array(size); let offset = 0;
  for (const chunk of chunks) { body.set(chunk, offset); offset += chunk.byteLength; }
  return body;
}
export async function handleStagingRequest(request: Request, path: string[], options: Options = {}): Promise<Response> {
  try {
    const env = options.env ?? process.env;
    const collectors = path[0] === "collectors";
    const serving = env.NEXT_PUBLIC_DATA_MODE === "staging-serving";
    const collectorPreview = !serving && env.STAGING_COLLECTOR_FRONTEND_ENABLED === "true";
    const legacyTikTok = collectorPreview && (
      path.length === 2 && (path[0] === "analytics" && path[1] === "proxy-image" ||
        path[0] === "sync" && path[1] === "jjayallday") ||
      path.length === 3 && path[0] === "analytics" && path[2] === "jjayallday" &&
        ["overview", "channel", "videos", "growth", "trends", "calendar", "best-time"].includes(path[1]));
    const collectorReader = collectors || legacyTikTok;
    if ((!serving && env.NEXT_PUBLIC_DATA_MODE !== "staging-v2") || env.STAGING_FRONTEND_ENABLED !== "true" || serving && env.STAGING_SERVING_ENABLED !== "true") return unavailable();
    if (collectors && !collectorPreview) return unavailable();
    const token = collectorReader ? env.STAGING_COLLECTOR_API_TOKEN : env.STAGING_API_TOKEN;
    if (!token || token.length < 32 || token.length > 512 || /\s/.test(token)) return unavailable();
    const incoming = new URL(request.url);
    if (!localHosts.has(incoming.hostname) || !["http:", "https:"].includes(incoming.protocol)) return unavailable(403);
    const origin = request.headers.get("origin");
    if (origin && origin !== incoming.origin) return unavailable(403);
    if (request.headers.get("sec-fetch-site") === "cross-site") return unavailable(403);
    if (request.method !== "GET") return unavailable(405);
    const rawBase = collectorReader ? (env.STAGING_COLLECTOR_API_BASE_URL ?? "http://127.0.0.1:5013/api")
      : (env.STAGING_API_BASE_URL ?? "http://127.0.0.1:5001/api");
    // Check the literal authority too: URL parsing normalizes alternative IPv4 representations.
    if (!/^http:\/\/(127\.0\.0\.1|\[::1\]):50(?:0[1-9]|[1-9][0-9])\/api\/?$/.test(rawBase)) return unavailable();
    const base = new URL(rawBase);
    let endpoint: string; let targetPath: string;
    if (collectors) {
      const prefix = "/api/v2/analytics/accounts";
      if (path.length === 2 && path[1] === "tiktok-overview") {
        endpoint = "overview"; targetPath = "/api/analytics/overview/jjayallday";
      } else if (path[1] !== "accounts") return unavailable(404);
      else if (path.length === 2) {
        endpoint = "collector-accounts"; targetPath = prefix;
      } else if (path.length === 4 && collectorId.test(path[2]) && ["publications", "stats", "overview"].includes(path[3])) {
        endpoint = path[3] === "publications" ? "collector-publications" : "collector-stats";
        targetPath = `${prefix}/${path[2]}/${path[3]}`;
      } else if (path.length === 6 && collectorId.test(path[2]) && path[3] === "publications" && collectorId.test(path[4]) && path[5] === "stats") {
        endpoint = "collector-stats"; targetPath = `${prefix}/${path[2]}/publications/${path[4]}/stats`;
      } else return unavailable(404);
    } else if (path.length === 2 && path[0] === "analytics" && path[1] === "proxy-image") {
      endpoint = "proxy-image"; targetPath = "/api/v2/analytics/proxy-image";
    } else if (path.length === 3 && path[0] === "analytics" && Object.hasOwn(queryKeys, path[1]) &&
      !path[1].startsWith("collector-") && !["proxy-image", "sync"].includes(path[1]) && /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}$/.test(path[2])) {
      endpoint = path[1]; targetPath = `/api/v2/analytics/${endpoint}/${encodeURIComponent(path[2])}`;
    } else if (path.length === 2 && path[0] === "sync" && /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}$/.test(path[1])) {
      endpoint = "sync"; targetPath = `/api/sync/${encodeURIComponent(path[1])}`;
    } else return unavailable(404);
    if(serving && endpoint!=="sync")targetPath=targetPath.replace('/api/v2/analytics','/api/serving/analytics');
    if(serving && endpoint==="sync")targetPath=targetPath.replace('/api/sync/','/api/serving/sync/');
    if (legacyTikTok) targetPath = targetPath.replace("/api/v2/analytics", "/api/analytics");
    const target = new URL(targetPath, base);
    for (const [key, value] of incoming.searchParams) {
      if (!queryKeys[endpoint].includes(key) || incoming.searchParams.getAll(key).length !== 1 || value.length > 4096) return unavailable(400);
      target.searchParams.set(key, value);
    }
    if (endpoint === "proxy-image" && !target.searchParams.get("url")) return unavailable(400);
    const transport = options.fetch ?? fetch;
    const init: RequestInit = { method: "GET", headers: { Authorization: `Bearer ${token}`, Accept: "application/json" }, redirect: "error", cache: "no-store", credentials: "omit", signal: AbortSignal.timeout(10_000) };
    const health = await transport(new URL("/health", base), init);
    if (!health.ok || health.redirected) return unavailable();
    const healthData = JSON.parse(new TextDecoder().decode(await boundedBody(health, 16_384)));
    if (healthData.status !== "OK" || healthData.dataMode !== (collectorReader ? "staging-collectors" : "staging-v2") || healthData.schedulerMode !== "off") return unavailable();
    if(serving && healthData.servingEnabled!==true)return unavailable();
    const response = await transport(target, { ...init, signal: AbortSignal.timeout(15_000) });
    if (!response.ok || response.redirected) return unavailable(collectorReader && [400, 404].includes(response.status) ? response.status : 503);
    const contentType = response.headers.get("content-type")?.split(";")[0].toLowerCase();
    const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
    if (endpoint === "proxy-image") {
      if (!contentType || !["image/jpeg", "image/png", "image/webp", "image/gif", "image/avif"].includes(contentType)) return unavailable();
      const body = await boundedBody(response, 5 * 1024 * 1024);
      return new Response(body, { headers: { ...headers, "Content-Type": contentType } });
    }
    if (contentType !== "application/json") return unavailable();
    const body = JSON.parse(new TextDecoder().decode(await boundedBody(response, 5 * 1024 * 1024)));
    if (endpoint !== "sync") {
      if(serving){
        const state=body.serving;
        if(!state || !['legacy','v2'].includes(state.mode) || body.apiVersion!==(state.mode==='v2'?2:1) || typeof state.epoch!=='string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(state.epoch) || state.mode==='legacy'&&state.readOnly!==true)return unavailable();
      } else if (collectors && endpoint === "overview") {
        if (body.status !== "Success" || !body.data?.period || !body.data?.quality) return unavailable();
      } else if (legacyTikTok) {
        if (body.status !== "Success" || body.data == null) return unavailable();
        return Response.json({ ...body, stagingLegacyTikTok: true }, { headers });
      } else if(body.apiVersion!==2)return unavailable();
    }
    return Response.json(body, { headers });
  } catch { return unavailable(); }
}
