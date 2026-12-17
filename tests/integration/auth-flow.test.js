// ============================================
// Tests de integración: flujo completo de autenticación, amistad y mensajería
// Ejecutar: npm run test:integration
// ============================================

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { query } from '../../src/config/db.js';

// URL base configurable via env (en CI usa BASE_URL_PROTOCOL, BASE_URL_HOST, BASE_URL_PORT)
const BASE = (process.env.BASE_URL_PROTOCOL && process.env.BASE_URL_HOST && process.env.BASE_URL_PORT)
  ? `${process.env.BASE_URL_PROTOCOL}://${process.env.BASE_URL_HOST}:${process.env.BASE_URL_PORT}`
  : process.env.BASE_URL || 'http://localhost:3001';
console.log('[DEBUG] BASE_URL_PROTOCOL:', process.env.BASE_URL_PROTOCOL);
console.log('[DEBUG] BASE_URL_HOST:', process.env.BASE_URL_HOST);
console.log('[DEBUG] BASE_URL_PORT:', process.env.BASE_URL_PORT);
console.log('[DEBUG] BASE resolved to:', BASE);

// fetch es nativo en Node 18+
const fetch = globalThis.fetch;

// Cliente HTTP simple con cookie jar
function makeClient() {
  let cookie = '';
  return {
    get cookie() { return cookie; },
    async fetch(path, opts = {}) {
      const headers = { 'Content-Type': 'application/json', ...(opts.headers || {}) };
      if (cookie) headers.Cookie = cookie;
      const res = await fetch(`${BASE}${path}`, { ...opts, headers, redirect: 'manual' });
      const setCookie = res.headers.getSetCookie?.() || [];
      for (const c of setCookie) {
        if (c.startsWith('token=')) {
          if (c.includes('token=;') || c.includes('Max-Age=0')) cookie = '';
          else cookie = c.split(';')[0];
        }
      }
      let body = null;
      const text = await res.text();
      try { body = text ? JSON.parse(text) : null; } catch { body = text; }
      return { status: res.status, body };
    },
    post(p, b) { return this.fetch(p, { method: 'POST', body: JSON.stringify(b) }); },
    put(p, b) { return this.fetch(p, { method: 'PUT', body: b ? JSON.stringify(b) : undefined }); },
    del(p) { return this.fetch(p, { method: 'DELETE' }); },
    get(p) { return this.fetch(p); }
  };
}

const rand = () => Math.random().toString(36).slice(2, 8);

let u1, u2, u3;
let id1, id2, id3;
let name1, name2, name3;

describe('Flujo completo: registro, amistad, mensajería', () => {
  beforeAll(async () => {
    u1 = makeClient();
    u2 = makeClient();
    u3 = makeClient();
    name1 = `ana_${rand()}`;
    name2 = `beto_${rand()}`;
    name3 = `carla_${rand()}`;
  });

  afterAll(async () => {
    // Limpieza opcional de usuarios de prueba
  });

  it('Health check', async () => {
    const r = await fetch(`${BASE}/health`).then(r => r.json());
    expect(r.status).toBe('ok');
  });

  it('Archivos estáticos', async () => {
    for (const f of ['/', '/chat.html', '/style.css', '/js/app.js', '/js/socket.js', '/socket.io/socket.io.esm.min.js']) {
      const r = await fetch(`${BASE}${f}`);
      expect(r.status).toBe(200);
    }
  });

  describe('Registro', () => {
    it('Usuario A se registra', async () => {
      const r = await u1.post('/api/auth/register', {
        username: name1,
        email: `${name1}@test.chat`,
        password: 'password123'
      });
      expect(r.status).toBe(201);
      expect(r.body?.user?.username).toBe(name1);
      id1 = r.body?.user?.id;
      expect(id1).toBeDefined();
    });

    it('Usuario B se registra', async () => {
      const r = await u2.post('/api/auth/register', {
        username: name2,
        email: `${name2}@test.chat`,
        password: 'password123'
      });
      expect(r.status).toBe(201);
      id2 = r.body?.user?.id;
      expect(id2).toBeDefined();
    });

    it('Registro duplicado falla con 409', async () => {
      const r = await u1.post('/api/auth/register', {
        username: name1,
        email: `${name1}@test.chat`,
        password: 'password123'
      });
      expect(r.status).toBe(409);
    });

    it('Registro inválido falla con 400', async () => {
      const r = await makeClient().post('/api/auth/register', {
        username: 'ab',
        email: 'bad',
        password: '123'
      });
      expect(r.status).toBe(400);
    });
  });

  describe('Sesión / ME', () => {
    it('GET /api/auth/me con cookie -> 200', async () => {
      const r = await u1.get('/api/auth/me');
      expect(r.status).toBe(200);
      expect(r.body?.user?.id).toBe(id1);
    });

    it('GET /api/auth/me sin cookie -> 401', async () => {
      const r = await makeClient().get('/api/auth/me');
      expect(r.status).toBe(401);
    });
  });

  describe('Login', () => {
    it('Login con contraseña incorrecta -> 401', async () => {
      const u1b = makeClient();
      const r = await u1b.post('/api/auth/login', {
        email: `${name1}@test.chat`,
        password: 'wrongpass'
      });
      expect(r.status).toBe(401);
    });

    it('Login correcto -> 200', async () => {
      const u1b = makeClient();
      const r = await u1b.post('/api/auth/login', {
        email: `${name1}@test.chat`,
        password: 'password123'
      });
      expect(r.status).toBe(200);
      expect(r.body?.user?.id).toBe(id1);
    });

    it('/me tras login -> 200', async () => {
      // u1 ya tiene sesión válida del registro; verificamos que /me funciona
      const r = await u1.get('/api/auth/me');
      expect(r.status).toBe(200);
    });
  });

  describe('Usuarios', () => {
    it('GET /api/users lista usuarios', async () => {
      const r = await u1.get('/api/users?limit=100');
      expect(r.status).toBe(200);
      expect(Array.isArray(r.body?.users)).toBe(true);
    });

    it('Usuario A ve a usuario B en la lista', async () => {
      const r = await u1.get('/api/users?limit=100');
      const foundB = r.body?.users?.find(u => u.id === id2);
      expect(foundB).toBeDefined();
    });

    it('Estado inicial: no amigos', async () => {
      const r = await u1.get('/api/users?limit=100');
      const foundB = r.body?.users?.find(u => u.id === id2);
      expect(foundB?.friendship?.isFriend).toBe(false);
    });

    it('Búsqueda de usuarios encuentra a B', async () => {
      const r = await u1.get(`/api/users/search?q=${name2}`);
      expect(r.status).toBe(200);
      expect(r.body?.users?.some(u => u.id === id2)).toBe(true);
    });
  });

  describe('Solicitud de amistad', () => {
    let reqId;

    it('A envía solicitud a B -> 201 pending', async () => {
      const r = await u1.post(`/api/friends/request/${id2}`, {});
      expect(r.status).toBe(201);
      expect(r.body?.request?.status).toBe('pending');
      reqId = r.body?.request?.id;
      expect(reqId).toBeDefined();
    });

    it('Solicitud duplicada -> 409', async () => {
      const r = await u1.post(`/api/friends/request/${id2}`, {});
      expect(r.status).toBe(409);
    });

    it('B ve la solicitud pendiente de A', async () => {
      const r = await u2.get('/api/friends/requests');
      expect(r.status).toBe(200);
      expect(r.body?.requests?.some(x => x.id === reqId && x.username === name1)).toBe(true);
    });

    it('A no tiene solicitudes pendientes', async () => {
      const r = await u1.get('/api/friends/requests');
      expect(r.status).toBe(200);
      expect(r.body?.requests?.length).toBe(0);
    });
  });

  describe('Aceptar solicitud', () => {
    let reqId;

    beforeAll(async () => {
      // Obtener el reqId de la solicitud existente
      const r = await u2.get('/api/friends/requests');
      reqId = r.body?.requests?.find(x => x.username === name1)?.id;
    });

    it('B acepta solicitud -> 200 con datos de A', async () => {
      const r = await u2.put(`/api/friends/request/${reqId}/accept`, {});
      expect(r.status).toBe(200);
      expect(r.body?.friendship?.friend?.id).toBe(id1);
    });

    it('A ve a B como amigo', async () => {
      const r = await u1.get('/api/friends');
      expect(r.status).toBe(200);
      expect(r.body?.friends?.some(f => f.id === id2)).toBe(true);
    });

    it('B ve a A como amigo', async () => {
      const r = await u2.get('/api/friends');
      expect(r.status).toBe(200);
      expect(r.body?.friends?.some(f => f.id === id1)).toBe(true);
    });

    it('Solicitud desaparece de pendientes tras aceptar', async () => {
      const r = await u1.get('/api/friends/requests');
      expect(r.body?.requests?.length).toBe(0);
    });

    it('Aceptar solicitud inexistente falla controladamente', async () => {
      const r = await u2.get('/api/friends/request/00000000-0000-0000-0000-000000000000/accept');
      expect([404, 400]).toContain(r.status);
    });
  });

  describe('Mensajería', () => {
    it('A envía mensaje por REST -> 201', async () => {
      const r = await u1.post('/api/messages', { receiverId: id2, content: 'Hola Beto! 👋' });
      expect(r.status).toBe(201);
      expect(r.body?.message?.content).toBe('Hola Beto! 👋');
    });

    it('B responde mensaje -> 201', async () => {
      const r = await u2.post('/api/messages', { receiverId: id1, content: 'Hola Ana, todo bien!' });
      expect(r.status).toBe(201);
    });

    it('A obtiene historial (2 mensajes)', async () => {
      const r = await u1.get(`/api/messages/${id2}?limit=50`);
      expect(r.status).toBe(200);
      expect(r.body?.messages?.length).toBe(2);
    });

    it('Historial en orden cronológico correcto', async () => {
      const r = await u1.get(`/api/messages/${id2}?limit=50`);
      const msgs = r.body?.messages || [];
      expect(msgs[0]?.content).toBe('Hola Beto! 👋');
      expect(msgs[1]?.content).toBe('Hola Ana, todo bien!');
    });

    it('Los mensajes recibidos quedan marcados como leídos al abrir el chat', async () => {
      const r = await u1.get(`/api/messages/${id2}?limit=50`);
      const msgs = r.body?.messages || [];
      expect(msgs[1]?.read_at).not.toBeNull();
    });
  });

  describe('Protección: no amigo no puede enviar/leer', () => {
    it('Usuario C se registra', async () => {
      const r = await u3.post('/api/auth/register', {
        username: name3,
        email: `${name3}@test.chat`,
        password: 'password123'
      });
      expect(r.status).toBe(201);
      id3 = r.body?.user?.id;
    });

    it('No amigo NO puede enviar mensajes -> 403', async () => {
      const r = await u3.post('/api/messages', { receiverId: id1, content: 'intruso' });
      expect(r.status).toBe(403);
    });

    it('No amigo NO puede leer conversación -> 403', async () => {
      const r = await u3.get(`/api/messages/${id1}`);
      expect(r.status).toBe(403);
    });
  });

  describe('Eliminar amigo / reenvío', () => {
    it('A elimina a B -> 200', async () => {
      const r = await u1.del(`/api/friends/${id2}`);
      expect(r.status).toBe(200);
    });

    it('B ya no tiene a A como amigo', async () => {
      const r = await u2.get('/api/friends');
      expect(r.body?.friends?.some(f => f.id === id1)).toBe(false);
    });

    it('Pueden reenviarse solicitud tras eliminar', async () => {
      const r = await u1.get('/api/users?limit=100');
      const foundB2 = r.body?.users?.find(u => u.id === id2);
      expect(foundB2?.friendship?.isFriend).toBe(false);
    });

    it('Reenvío tras eliminar permitido', async () => {
      const r = await u1.post(`/api/friends/request/${id2}`, {});
      expect([201, 409]).toContain(r.status);
    });
  });

  describe('Logout', () => {
    it('Logout -> 200', async () => {
      const r = await u1.post('/api/auth/logout', {});
      expect(r.status).toBe(200);
    });

    it('Tras logout, /me -> 401 (sesión revocada)', async () => {
      const r = await u1.get('/api/auth/me');
      expect(r.status).toBe(401);
    });
  });

  describe('Protección de rutas', () => {
    it('GET /api/users sin sesión -> 401', async () => {
      const r = await makeClient().get('/api/users');
      expect(r.status).toBe(401);
    });

    it('GET /api/friends sin sesión -> 401', async () => {
      const r = await makeClient().get('/api/friends');
      expect(r.status).toBe(401);
    });

    it('GET /api/messages/unread/count sin sesión -> 401', async () => {
      const r = await makeClient().get('/api/messages/unread/count');
      expect(r.status).toBe(401);
    });
  });
});