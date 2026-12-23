import { reportingDate } from './reporting';
import { shiftDate } from './overviewModel';

export interface Reading { at: Date; views: number }
/** Views gained on one Bangkok day; NULL when they are unknown. `estimated` marks an even share of readings more than a day apart. */
export interface DayGain { date: string; views: number | null; estimated: boolean }

const HOUR = 3_600_000;
/** Readings are taken daily at a random minute, so anything up to this apart still pins the gain to its day. */
const DAILY_GAP = 36 * HOUR;
/** Across a longer gap than this, nothing is said about the days in between. */
const LONGEST_GAP = 72 * HOUR;
/** A clip first read within this time is followed from zero views at publication. */
const FROM_START = 48 * HOUR;
const midnight = (date: string) => Date.parse(`${date}T00:00:00+07:00`);

/**
 * Views gained per Bangkok day, from readings of a lifetime counter taken at any time. The counter at each midnight is read
 * off the line between the readings around it. Only days that are fully covered are listed, so a day in progress never looks low.
 */
export function dailyGains(published: Date, readings: Reading[]): { fromStart: boolean; days: DayGain[] } {
    const points = readings.filter(reading => reading.at > published).sort((a, b) => a.at.getTime() - b.at.getTime()).map(({ at, views }) => ({ at: at.getTime(), views }));
    if (!points.length) return { fromStart: false, days: [] };
    const fromStart = points[0].at - published.getTime() <= FROM_START;
    if (fromStart) points.unshift({ at: published.getTime(), views: 0 });
    const last = points[points.length - 1].at, days: DayGain[] = [];
    for (let date = reportingDate(new Date(points[0].at)); ; date = shiftDate(date, 1)) {
        const start = Math.max(midnight(date), fromStart ? points[0].at : 0), end = midnight(shiftDate(date, 1));
        if (end > last) break;
        if (start < points[0].at) continue;
        let views: number | null = 0, estimated = false;
        for (let i = 1; i < points.length; i++) {
            const a = points[i - 1], b = points[i], overlap = Math.min(b.at, end) - Math.max(a.at, start);
            if (overlap <= 0) continue;
            // A counter that went down is a correction by the platform, not a loss of views on that day.
            if (b.at - a.at > LONGEST_GAP || b.views < a.views) { views = null; break; }
            views += (b.views - a.views) * overlap / (b.at - a.at);
            if (b.at - a.at > DAILY_GAP) estimated = true;
        }
        days.push({ date, views: views === null ? null : Math.round(views), estimated: views !== null && estimated });
    }
    // Unknown days before the first known one, or after the last, add nothing.
    const known = days.map(day => day.views !== null), first = known.indexOf(true);
    return { fromStart: fromStart && first === 0, days: first < 0 ? [] : days.slice(first, known.lastIndexOf(true) + 1) };
}
