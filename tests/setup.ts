// Configuración global para tests de Vitest
import { beforeAll, afterAll, vi } from 'vitest';

// Aumentar timeout para operaciones de BD
vi.setConfig({ testTimeout: 30000 });

// Variables de entorno para tests
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'test-secret-key-for-testing-only';
process.env.JWT_EXPIRES_IN = '1h';
process.env.DATABASE_URL = process.env.DATABASE_URL || 'postgresql://chat_app:chat_app_password@localhost:5432/localchat';
process.env.PORT = '3001';
process.env.FRONTEND_URL = 'http://localhost:3001';

beforeAll(async () => {
  // Esperar a que la BD esté lista (en CI docker-compose.test.yml lo hace)
  // Aquí solo aseguramos que las variables estén seteadas
});

afterAll(async () => {
  // Limpieza global si es necesaria
});