const configuredUrl = process.env.NEXT_PUBLIC_API_URL;

if (!configuredUrl && process.env.NODE_ENV === "production") {
  throw new Error("Set NEXT_PUBLIC_API_URL to the backend URL before building for production.");
}

export const API_BASE_URL = (configuredUrl || "http://localhost:5001/api").replace(/\/$/, "");
