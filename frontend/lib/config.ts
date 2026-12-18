const configuredUrl = process.env.NEXT_PUBLIC_API_URL;
const dataMode = process.env.NEXT_PUBLIC_DATA_MODE;
if (dataMode && !["legacy","staging-v2","staging-serving"].includes(dataMode)) {
  throw new Error("Invalid NEXT_PUBLIC_DATA_MODE");
}
export const IS_STAGING_SERVING = dataMode === "staging-serving";
export const IS_STAGING_V2 = dataMode === "staging-v2" || IS_STAGING_SERVING;

if (!IS_STAGING_V2 && !configuredUrl && process.env.NODE_ENV === "production") {
  throw new Error("Set NEXT_PUBLIC_API_URL to the backend URL before building for production.");
}

export const API_BASE_URL = IS_STAGING_V2 ? "/api/staging" : (configuredUrl || "http://localhost:5001/api").replace(/\/$/, "");
