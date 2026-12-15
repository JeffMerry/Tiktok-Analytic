import db from '../config/db';
import { getOverview as readOverview } from './overviewModel';
export { buildOverview, shiftDate } from './overviewModel';
export type { OverviewVideo } from './overviewModel';
export const getOverview = (username: string, days: number, query = db.query, now = new Date()) =>
    readOverview(username, days, query, now);
