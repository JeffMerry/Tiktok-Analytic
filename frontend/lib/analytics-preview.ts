export function isAnalyticsPreview(env: NodeJS.ProcessEnv = process.env) {
  return env.VERCEL_ENV === "preview" &&
    env.VERCEL_GIT_COMMIT_REF === "codex/multiplatform-analytics";
}

export function isYouTubeProductionEnabled(env: NodeJS.ProcessEnv = process.env) {
  return env.VERCEL_ENV === "production" && env.YOUTUBE_PRODUCTION_ENABLED === "true" &&
    Boolean(env.YOUTUBE_PRODUCTION_READER_URL && env.YOUTUBE_PRODUCTION_READER_CA);
}
