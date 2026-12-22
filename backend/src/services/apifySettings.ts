function apifyNumber(env: NodeJS.ProcessEnv, key: string, fallback: number, min: number, max: number) {
    if (env[key] === undefined || env[key] === '') return fallback;
    const value = Number(env[key]);
    if (!/^\d+(\.\d+)?$/.test(env[key]!) || value < min || value > max) throw new Error(`Invalid ${key}`);
    return value;
}

/** Apify settings: APIFY_MONTHLY_BUDGET_USD caps spend below the plan, APIFY_RESERVE_USD is never spent by the sync. */
export function apifySettings(env: NodeJS.ProcessEnv = process.env) {
    return {
        monthlyUsd: env.APIFY_MONTHLY_BUDGET_USD ? apifyNumber(env, 'APIFY_MONTHLY_BUDGET_USD', 0, 0.5, 1000) : null,
        reserveUsd: apifyNumber(env, 'APIFY_RESERVE_USD', 0.1, 0, 100),
        instagramPosts: Math.round(apifyNumber(env, 'APIFY_INSTAGRAM_POSTS', 12, 1, 50)),
        facebookPosts: Math.round(apifyNumber(env, 'APIFY_FACEBOOK_POSTS', 6, 1, 50)),
    };
}
