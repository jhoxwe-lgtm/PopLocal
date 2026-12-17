// ============================================
// Tests unitarios: middleware de validación (Zod)
// Ejecutar: npm run test:unit
// ============================================

import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import { schemas } from '../../src/middleware/validation.js';

describe('Middleware de validación (schemas Zod)', () => {
  describe('register', () => {
    it('usuario válido pasa', () => {
      const result = schemas.register.safeParse({
        body: { username: 'testuser', email: 'test@test.chat', password: 'password123' }
      });
      expect(result.success).toBe(true);
    });

    it('username muy corto falla', () => {
      const result = schemas.register.safeParse({
        body: { username: 'ab', email: 'test@test.chat', password: 'password123' }
      });
      expect(result.success).toBe(false);
    });

    it('email inválido falla', () => {
      const result = schemas.register.safeParse({
        body: { username: 'testuser', email: 'bad-email', password: 'password123' }
      });
      expect(result.success).toBe(false);
    });

    it('password muy corto falla', () => {
      const result = schemas.register.safeParse({
        body: { username: 'testuser', email: 'test@test.chat', password: '123' }
      });
      expect(result.success).toBe(false);
    });

    it('password muy largo falla', () => {
      const result = schemas.register.safeParse({
        body: { username: 'testuser', email: 'test@test.chat', password: 'a'.repeat(129) }
      });
      expect(result.success).toBe(false);
    });
  });

  describe('login', () => {
    it('credenciales válidas pasan', () => {
      const result = schemas.login.safeParse({
        body: { email: 'test@test.chat', password: 'password123' }
      });
      expect(result.success).toBe(true);
    });

    it('email faltante falla', () => {
      const result = schemas.login.safeParse({
        body: { password: 'password123' }
      });
      expect(result.success).toBe(false);
    });
  });

  describe('sendMessage', () => {
    it('mensaje válido con clientMessageId pasa', () => {
      const result = schemas.sendMessage.safeParse({
        body: { receiverId: '00000000-0000-4000-8000-000000000000', content: 'Hola', clientMessageId: '00000000-0000-4000-8000-000000000000' }
      });
      expect(result.success).toBe(true);
    });

    it('mensaje válido sin clientMessageId pasa', () => {
      const result = schemas.sendMessage.safeParse({
        body: { receiverId: '00000000-0000-4000-8000-000000000000', content: 'Hola' }
      });
      expect(result.success).toBe(true);
    });

    it('clientMessageId inválido falla', () => {
      const result = schemas.sendMessage.safeParse({
        body: { receiverId: '00000000-0000-4000-8000-000000000000', content: 'Hola', clientMessageId: 'no-es-uuid' }
      });
      expect(result.success).toBe(false);
    });

    it('contenido vacío falla', () => {
      const result = schemas.sendMessage.safeParse({
        body: { receiverId: '00000000-0000-4000-8000-000000000000', content: '' }
      });
      expect(result.success).toBe(false);
    });

    it('contenido muy largo falla', () => {
      const result = schemas.sendMessage.safeParse({
        body: { receiverId: '00000000-0000-4000-8000-000000000000', content: 'a'.repeat(5001) }
      });
      expect(result.success).toBe(false);
    });

    it('receiverId inválido falla', () => {
      const result = schemas.sendMessage.safeParse({
        body: { receiverId: 'no-es-uuid', content: 'Hola' }
      });
      expect(result.success).toBe(false);
    });
  });

  describe('getMessages (paginación)', () => {
    it('parámetros válidos pasan', () => {
      const result = schemas.getMessages.safeParse({
        params: { friendId: '00000000-0000-4000-8000-000000000000' },
        query: { limit: '50', before: '00000000-0000-4000-8000-000000000001' }
      });
      expect(result.success).toBe(true);
    });

    it('limit por defecto es 50', () => {
      const result = schemas.getMessages.safeParse({
        params: { friendId: '00000000-0000-4000-8000-000000000000' },
        query: {}
      });
      expect(result.success).toBe(true);
      expect(result.data.query.limit).toBe(50);
    });

    it('limit > 100 falla', () => {
      const result = schemas.getMessages.safeParse({
        params: { friendId: '00000000-0000-4000-8000-000000000000' },
        query: { limit: '101' }
      });
      expect(result.success).toBe(false);
    });

    it('before inválido falla', () => {
      const result = schemas.getMessages.safeParse({
        params: { friendId: '00000000-0000-4000-8000-000000000000' },
        query: { before: 'no-es-uuid' }
      });
      expect(result.success).toBe(false);
    });
  });

  describe('updateProfile', () => {
    it('username válido pasa', () => {
      const result = schemas.updateProfile.safeParse({
        body: { username: 'nuevouser' }
      });
      expect(result.success).toBe(true);
    });

    it('avatar_url válido pasa', () => {
      const result = schemas.updateProfile.safeParse({
        body: { avatar_url: 'https://example.com/avatar.png' }
      });
      expect(result.success).toBe(true);
    });

    it('ambos campos válidos pasan', () => {
      const result = schemas.updateProfile.safeParse({
        body: { username: 'nuevouser', avatar_url: 'https://example.com/avatar.png' }
      });
      expect(result.success).toBe(true);
    });

    it('sin campos pasa (campos opcionales)', () => {
      const result = schemas.updateProfile.safeParse({
        body: {}
      });
      expect(result.success).toBe(true);
    });

    it('avatar_url inválido falla', () => {
      const result = schemas.updateProfile.safeParse({
        body: { avatar_url: 'no-es-url' }
      });
      expect(result.success).toBe(false);
    });
  });

  describe('sendFriendRequest', () => {
    it('userId UUID válido pasa', () => {
      const result = schemas.sendFriendRequest.safeParse({
        params: { userId: '00000000-0000-4000-8000-000000000000' }
      });
      expect(result.success).toBe(true);
    });

    it('userId inválido falla', () => {
      const result = schemas.sendFriendRequest.safeParse({
        params: { userId: 'no-es-uuid' }
      });
      expect(result.success).toBe(false);
    });
  });

  describe('respondFriendRequest', () => {
    it('requestId UUID válido pasa', () => {
      const result = schemas.respondFriendRequest.safeParse({
        params: { id: '00000000-0000-4000-8000-000000000000' }
      });
      expect(result.success).toBe(true);
    });

    it('requestId inválido falla', () => {
      const result = schemas.respondFriendRequest.safeParse({
        params: { id: 'no-es-uuid' }
      });
      expect(result.success).toBe(false);
    });
  });

  describe('friendParams', () => {
    it('friendId UUID válido pasa', () => {
      const result = schemas.friendParams.safeParse({
        params: { friendId: '00000000-0000-4000-8000-000000000000' }
      });
      expect(result.success).toBe(true);
    });

    it('friendId inválido falla', () => {
      const result = schemas.friendParams.safeParse({
        params: { friendId: 'no-es-uuid' }
      });
      expect(result.success).toBe(false);
    });
  });
});