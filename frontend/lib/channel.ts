import { API_BASE_URL } from "@/lib/config";

/** One creator, with an account on each platform. */
export interface Channel { slug: string; name: string; avatar_url: string | null }

/** Remembers the chosen channel. A cookie, so the server can render that channel's figures at once. */
export const CHANNEL_COOKIE = "beenoi-channel";

/** A usable slug, or NULL for the default channel. */
export const channelSlug = (value: string | undefined | null) => value && /^[a-z0-9][a-z0-9-]{0,49}$/.test(value) ? value : null;

export function rememberChannel(slug: string) {
  document.cookie = `${CHANNEL_COOKIE}=${slug}; Path=/; Max-Age=31536000; SameSite=Lax${window.location.protocol === "https:" ? "; Secure" : ""}`;
}

/** The query part that asks the API for a channel; the API answers with the first one when none is named. */
export const channelQuery = (slug: string | null, joiner: "?" | "&") => slug ? `${joiner}creator=${slug}` : "";

/** The channels with data, the default one first; empty when they cannot be read, and the switch then stays hidden. */
export async function readChannels(): Promise<Channel[]> {
  try {
    const response = await fetch(`${API_BASE_URL}/social/creators`, { next: { revalidate: 300 }, signal: AbortSignal.timeout(10_000) });
    return response.ok ? (await response.json() as { data: Channel[] }).data : [];
  } catch { return []; }
}
