export function isHostedYouTubePreview(host: string, env: Record<string, string | undefined> = process.env) {
  const deployment = env.VERCEL_URL;
  return env.VERCEL_ENV === "preview" && env.YOUTUBE_HOSTED_PREVIEW_ENABLED === "true" &&
    typeof deployment === "string" && /^[a-z0-9][a-z0-9-]*\.vercel\.app$/.test(deployment) && deployment === host;
}

export async function readHostedYouTube(parts: string[], params?: Record<string, string>,
  env: Record<string, string | undefined> = process.env, transport: typeof fetch = fetch) {
  if (env.VERCEL_ENV !== "preview" || env.YOUTUBE_HOSTED_PREVIEW_ENABLED !== "true") throw Error("YouTube preview disabled");
  const origin = new URL(env.YOUTUBE_PREVIEW_API_ORIGIN ?? "");
  const token = env.YOUTUBE_PREVIEW_API_TOKEN ?? "";
  if (origin.protocol !== "https:" || origin.port || origin.username || origin.password || origin.hash ||
      origin.search || origin.pathname !== "/" || !/^(?:[a-z0-9-]+\.)+[a-z]{2,}$/.test(origin.hostname) ||
      /\.(?:local|localhost|internal|test|invalid)$/.test(origin.hostname) || !/^[A-Za-z0-9_-]{40,160}$/.test(token)) {
    throw Error("YouTube preview upstream is invalid");
  }
  const url = new URL(`/api/v2/analytics/${parts.map(encodeURIComponent).join("/")}`, origin);
  if (params) url.search = new URLSearchParams(params).toString();
  const response = await transport(url, {
    headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
    redirect: "error", credentials: "omit", cache: "no-store", signal: AbortSignal.timeout(12_000),
  });
  const limit = 512 * 1024;
  if (!response.ok || response.redirected || !response.headers.get("content-type")?.startsWith("application/json") ||
      !response.body || Number(response.headers.get("content-length")) > limit) throw Error("YouTube preview unavailable");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let json = "", bytes = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > limit) throw Error("YouTube preview response too large");
      json += decoder.decode(value, { stream: true });
    }
    return JSON.parse(json + decoder.decode());
  } finally { await reader.cancel(); }
}
