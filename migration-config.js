/**
 * Configuración de node-pg-migrate
 * Uso: npx node-pg-migrate [up|down|create|status] --config migration-config.js
 */
export default {
  // Directorio donde se guardan los archivos de migración
  migrationsDir: './migrations',

  // Función que retorna la configuración de conexión a la BD
  // Se usa DATABASE_URL del entorno (definida en docker-compose, .env, CI, etc.)
  databaseUrl: process.env.DATABASE_URL || 'postgresql://chat_app:chat_app_password@localhost:5432/localchat',

  // Opciones de migración
  direction: 'up',           // Por defecto: up
  verbose: true,             // Log detallado
  dryRun: false,             // No ejecutar, solo mostrar SQL
  checkOrder: true,          // Verificar orden de migraciones
  singleTransaction: false,  // Cada migración en su propia transacción (para DDL largo)
  lockTimeout: 30000,        // 30s para obtener lock de migración
  migrationTableName: 'pgmigrations', // Tabla de control de migraciones aplicadas

  // Decorador para nombres de archivo de migración
  decorate: (name) => `_${name}`,

  // Callbacks opcionales
  onMigrationStart: (migration) => {
    console.log(`🔄 Iniciando migración: ${migration}`);
  },
  onMigrationComplete: (migration, direction) => {
    console.log(`✅ Migración ${direction}: ${migration}`);
  },
};