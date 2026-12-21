export function isAnalyticsPreview(env: NodeJS.ProcessEnv = process.env) {
  return env.VERCEL_ENV === "preview" &&
    env.VERCEL_GIT_COMMIT_REF === "codex/multiplatform-analytics";
}
