/**
 * Runner de migraciones para node-pg-migrate
 * Se ejecuta al arrancar la aplicación (antes de server.js)
 * Uso: node database/run-migrations.js
 */

import { runner } from 'node-pg-migrate';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

async function runMigrations() {
  const databaseUrl = process.env.DATABASE_URL;

  if (!databaseUrl) {
    console.error('❌ DATABASE_URL no está definido');
    process.exit(1);
  }

  console.log('🔄 Ejecutando migraciones de base de datos...');
  console.log(`📦 BD: ${databaseUrl.replace(/:[^:@]*@/, ':****@')}`);

  try {
    const migrationsRun = await runner({
      databaseUrl,
      dir: path.resolve(__dirname, '..', 'migrations'),
      direction: 'up',
      verbose: true,
      checkOrder: true,
      migrationsTable: 'pgmigrations',
      // No usar transacción única para permitir DDL largo (CREATE INDEX CONCURRENTLY, etc.)
      singleTransaction: false,
      // Timeout para locks de migración
      lockTimeout: 30000,
      // Callbacks de logging
      onMigrationStart: (migration) => {
        console.log(`  ▶️  ${migration}`);
      },
      onMigrationComplete: (migration, direction) => {
        console.log(`  ✅ ${direction.toUpperCase()}: ${migration}`);
      },
    });

    if (migrationsRun.length > 0) {
      console.log(`✅ ${migrationsRun.length} migración(es) aplicada(s):`);
      migrationsRun.forEach(m => console.log(`   - ${m}`));
    } else {
      console.log('✅ Base de datos ya actualizada (sin migraciones pendientes)');
    }

  } catch (error) {
    console.error('❌ Error ejecutando migraciones:', error.message);
    if (error.stack) console.error(error.stack);
    process.exit(1);
  }
}

// Ejecutar si se llama directamente
if (import.meta.url === `file://${process.argv[1]}`) {
  await runMigrations();
}

export { runMigrations };