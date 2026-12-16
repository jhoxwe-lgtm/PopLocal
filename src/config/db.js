import pg from 'pg';
import { env } from './env.js';

const { Pool } = pg;

export const pool = new Pool({
    connectionString: env.DATABASE_URL,
    max: 20,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 5000,
    ssl: env.DATABASE_SSL
        ? {
            rejectUnauthorized: env.DATABASE_SSL_REJECT_UNAUTHORIZED,
            ca: env.DATABASE_SSL_CA || undefined
        }
        : false
});

// Test conexión al iniciar
pool.on('connect', () => {
    console.log('📦 Nueva conexión PostgreSQL establecida');
});

pool.on('error', (err) => {
    console.error('❌ Error inesperado en pool PostgreSQL:', err);
});

// Helper para queries con logging en desarrollo
export async function query(text, params) {
    const start = Date.now();
    try {
        const res = await pool.query(text, params);
        if (env.NODE_ENV === 'development') {
            console.log(`📊 Query: ${text.substring(0, 80)}... (${res.rowCount} filas, ${Date.now() - start}ms)`);
        }
        return res;
    } catch (err) {
        console.error('❌ Query error:', err.message);
        throw err;
    }
}

// Helper para transacciones
export async function transaction(callback) {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const result = await callback(client);
        await client.query('COMMIT');
        return result;
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        client.release();
    }
}

// Verificar conexión al inicio
export async function checkConnection() {
    try {
        await pool.query('SELECT NOW()');
        console.log('✅ PostgreSQL conectado correctamente');
        return true;
    } catch (err) {
        console.error('❌ No se pudo conectar a PostgreSQL:', err.message);
        return false;
    }
}
