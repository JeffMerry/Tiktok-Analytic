import type { DatabaseQuery } from '../config/db';
import { normalizeHandle } from './syncConfig';
import { PLATFORMS, type Platform } from './syncTypes';

export interface Creator { id: string; slug: string; name: string; avatar_url: string | null }

/** Channels with at least one active account, the default one first. */
export async function listCreators(query: DatabaseQuery): Promise<Creator[]> {
    return (await query<Creator>(`SELECT c.id::text AS id, c.slug, c.name, face.avatar_url FROM social.creators c
        CROSS JOIN LATERAL (SELECT COALESCE(a.stored_avatar_url, a.avatar_url) AS avatar_url FROM social.accounts a
            WHERE a.creator_id = c.id AND a.is_active
            ORDER BY a.stored_avatar_url IS NULL, a.avatar_url IS NULL, array_position($1::text[], a.platform) LIMIT 1) face
        ORDER BY c.id`, [PLATFORMS])).rows;
}

/**
 * The creator to report on: the one asked for, or the first when none or an unknown one is asked for (a saved choice may
 * outlive its channel). NULL when no creator is set up; accounts without a creator are then reported together.
 */
export async function chosenCreator(query: DatabaseQuery, slug: unknown): Promise<string | null> {
    const creators = await listCreators(query);
    return (creators.find(creator => creator.slug === slug) ?? creators[0])?.id ?? null;
}

/** Puts an account that has already been collected under a creator, which is created when new. Its data then shows on the dashboard. */
export async function assignAccount(query: DatabaseQuery, input: { slug: string; name?: string; platform: string; handle: string }) {
    if (!/^[a-z0-9][a-z0-9-]{0,49}$/.test(input.slug)) throw new Error('Invalid creator slug: use a-z, 0-9 and -');
    if (!PLATFORMS.includes(input.platform as Platform)) throw new Error('Invalid platform');
    const handle = normalizeHandle(input.handle, input.platform);
    const account = (await query<{ id: string; display_name: string | null }>(
        'SELECT id, display_name FROM social.accounts WHERE platform=$1 AND handle=$2', [input.platform, handle])).rows[0];
    if (!account) throw new Error(`${input.platform}/${handle} is not collected yet; sync or import it first`);
    let creator = (await query<{ id: string; name: string }>('SELECT id, name FROM social.creators WHERE slug=$1', [input.slug])).rows[0];
    if (!creator) {
        const name = input.name?.trim();
        if (!name) throw new Error(`Creator ${input.slug} is new; give its name as the last argument`);
        creator = (await query<{ id: string; name: string }>('INSERT INTO social.creators(slug,name) VALUES($1,$2) RETURNING id, name', [input.slug, name])).rows[0];
    }
    await query('UPDATE social.accounts SET creator_id=$2 WHERE id=$1', [account.id, creator.id]);
    return { creator: creator.name, platform: input.platform, handle, displayName: account.display_name };
}
