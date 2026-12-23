/** How a fresh clip is doing against earlier clips of its account at the same age, and where its views usually end up. */

/** Forecasts are for the views two weeks after publishing; later growth is too uneven to call. */
export const FORECAST_HOURS = 14 * 24;
/**
 * Before this age the range is too wide to help. Tried on past TikTok clips using only the clips before each one, the
 * true two-week views fell inside the range for about eight in ten (73-90% from two to ten days old).
 */
export const FORECAST_FROM_HOURS = 48;
/** A clip's first hours depend mostly on the time of day it was posted. */
export const RATIO_FROM_HOURS = 24;
/** Only clips this recent set the usual level, so it follows the channel's current size. */
export const REFERENCE_DAYS = 120;
/** Clips are followed until the forecast's end. */
export const RECENT_DAYS = 14;
/** Fewer earlier clips than this give neither a usual level nor a range. */
export const REFERENCE_MIN = 20;
/** Snapshots further apart than this are not joined, since the views in between are unknown. */
const MAX_GAP_HOURS = 72;

export interface CurvePoint { hours: number; views: number }
/** A clip's views by age in hours, oldest first. */
export type Curve = CurvePoint[];

/** Views at an age, read off the line between the snapshots either side; NULL outside them. */
export function viewsAt(curve: Curve, hours: number): number | null {
    const next = curve.findIndex(point => point.hours >= hours);
    if (next === -1) return null;
    const after = curve[next];
    if (after.hours === hours) return after.views;
    const before = curve[next - 1];
    if (!before || after.hours - before.hours > MAX_GAP_HOURS) return null;
    return before.views + (after.views - before.views) * (hours - before.hours) / (after.hours - before.hours);
}

/** The value a share of the way up the sorted list, between neighbours where needed. */
export function quantile(values: number[], share: number): number {
    const sorted = [...values].sort((a, b) => a - b), at = (sorted.length - 1) * share, low = Math.floor(at);
    return sorted[low] + (sorted[Math.min(low + 1, sorted.length - 1)] - sorted[low]) * (at - low);
}

export interface Progress {
    /** Views as a multiple of the median earlier clip at the same age. */
    ratio: number | null;
    /** Expected views at two weeks, with the range that 90% of the earlier clips' growth falls in. */
    forecast: { low: number; middle: number; high: number } | null;
    /** How many earlier clips could be compared. */
    references: number;
}

export function progress(now: CurvePoint, references: Curve[]): Progress {
    const same = references.map(curve => viewsAt(curve, now.hours)).filter(value => value !== null && value > 0) as number[];
    const usual = now.hours >= RATIO_FROM_HOURS && same.length >= REFERENCE_MIN ? quantile(same, 0.5) : 0;
    const growth = references.flatMap(curve => {
        const then = viewsAt(curve, now.hours), end = viewsAt(curve, FORECAST_HOURS);
        return then && end ? [end / then] : [];
    });
    const known = now.hours >= FORECAST_FROM_HOURS && now.hours < FORECAST_HOURS && growth.length >= REFERENCE_MIN;
    return {
        ratio: usual > 0 ? now.views / usual : null, references: same.length,
        forecast: known ? { low: now.views * quantile(growth, 0.05), middle: now.views * quantile(growth, 0.5), high: now.views * quantile(growth, 0.95) } : null,
    };
}
