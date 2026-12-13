export function canSendAdminToken(apiUrl: string, pageOrigin: string) {
  try {
    const api = new URL(apiUrl), page = new URL(pageOrigin);
    if (api.username || api.password) return false;
    const local = (host: string) => host === "localhost" || host === "127.0.0.1";
    if (local(page.hostname) && local(api.hostname)) return ["http:", "https:"].includes(api.protocol);
    return page.protocol === "https:" && api.protocol === "https:" && !local(api.hostname);
  } catch { return false; }
}
