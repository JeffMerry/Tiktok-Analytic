import { Pool, QueryResult, QueryResultRow } from 'pg';
import dotenv from 'dotenv';
import dns from 'dns';

dotenv.config();

dns.setDefaultResultOrder('ipv4first');

const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    connectionTimeoutMillis: 10000,
    statement_timeout: 15000,
});

pool.on('connect', () => {
    console.log('PostgreSQL (Supabase) Connected Successfully');
});

pool.on('error', (err: Error) => {
    console.error('Unexpected DB Error:', err);
    process.exit(-1);
});

export default{
    query: <T extends QueryResultRow = any>(
        text: string,
        params?: any[]
    ) : Promise<QueryResult<T>> => pool.query<T>(text, params),
    transaction: async <T>(work: (query: DatabaseQuery) => Promise<T>): Promise<T> => {
        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            const result = await work((text, params) => client.query(text, params));
            await client.query('COMMIT');
            return result;
        } catch (error) {
            await client.query('ROLLBACK');
            throw error;
        } finally { client.release(); }
    },
};

export type DatabaseQuery = <T extends QueryResultRow = QueryResultRow>(text: string, params?: unknown[]) => Promise<{ rows: T[] }>;
export interface Database {
    query: DatabaseQuery;
    transaction<T>(work: (query: DatabaseQuery) => Promise<T>): Promise<T>;
}
