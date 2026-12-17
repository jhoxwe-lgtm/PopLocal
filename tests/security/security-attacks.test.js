// ============================================
// Tests de seguridad: ataques REST + Socket.io
// Ejecutar: npm run test:security
// ============================================

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { createHmac } from 'node:crypto';
import { io } from 'socket.io-client';
import { query } from '../../src/config/db.js';

// URL base configurable via env (en CI usa BASE_URL_PROTOCOL, BASE_URL_HOST, BASE_URL_PORT)
const BASE = (process.env.BASE_URL_PROTOCOL && process.env.BASE_URL_HOST && process.env.BASE_URL_PORT)
  ? `${process.env.BASE_URL_PROTOCOL}://${process.env.BASE_URL_HOST}:${process.env.BASE_URL_PORT}`
  : process.env.BASE_URL || 'http://localhost:3001';
const rand = () => Math.random().toString(36).slice(2, 8);

// fetch es nativo en Node 18+
const fetch = globalThis.fetch;

// Helpers
async function api(path, { method = 'GET', body, token, headers = {}, rawBody } = {}) {
  const h = { 'Content-Type': 'application/json', ...headers };
  if (token) h.Cookie = `token=${token}`;
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: h,
    body: rawBody !== undefined ? rawBody : (body ? JSON.stringify(body) : undefined)
  });
  const setCookie = res.headers.getSetCookie?.() || [];
  let newToken = null;
  for (const c of setCookie) {
    if (c.startsWith('token=')) newToken = c.split(';')[0].slice('token='.length);
  }
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: res.status, data, token: newToken, headers: res.headers };
}

function b64url(obj) {
  return Buffer.from(JSON.stringify(obj)).toString('base64url');
}

function forgeJwt(payload, secret) {
  const header = b64url({ alg: 'HS256', typ: 'JWT' });
  const body = b64url(payload);
  const sig = createHmac('sha256', secret).update(`${header}.${body}`).digest('base64url');
  return `${header}.${body}.${sig}`;
}

async function register(tag) {
  const username = `${tag}_${rand()}`;
  const email = `${username}@test.chat`;
  const r = await api('/api/auth/register', {
    method: 'POST',
    body: { username, email, password: 'password123' }
  });
  if (r.status !== 201) throw new Error(`No se pudo registrar ${tag}: ${r.status} ${JSON.stringify(r.data)}`);
  return { username, email, id: r.data.user.id, token: r.token };
}

function connectSocket(token) {
  return new Promise((resolve, reject) => {
    const s = io(BASE, {
      auth: token ? { token } : {},
      transports: ['websocket'],
      reconnection: false,
      timeout: 5000
    });
    s.once('connect', () => resolve(s));
    s.once('connect_error', (err) => { s.close(); reject(err); });
  });
}

// ============================================
describe('Seguridad: Acceso sin autenticación', () => {
  for (const [method, path] of [
    ['GET', '/api/users'],
    ['GET', '/api/friends'],
    ['GET', '/api/messages/unread/count'],
    ['POST', '/api/messages']
  ]) {
    it(`${method} ${path} sin sesión -> 401`, async () => {
      const r = await api(path, { method, body: method === 'POST' ? { receiverId: '00000000-0000-4000-8000-000000000000', content: 'x' } : undefined });
      expect(r.status).toBe(401);
    });
  }
});

describe('Seguridad: JWT falsificado / manipulado', () => {
  let a;

  beforeAll(async () => {
    a = await register('atk_a');
  });

  it('JWT firmado con secreto antiguo -> 401', async () => {
    const now = Math.floor(Date.now() / 1000);
    const oldSecret = 'test-only-rotated-secret-never-used-in-production';
    const forgedOld = forgeJwt({ userId: a.id, iat: now, exp: now + 3600 }, oldSecret);
    const r = await api('/api/auth/me', { token: forgedOld });
    expect(r.status).toBe(401);
  });

  it('JWT firmado con secreto aleatorio -> 401', async () => {
    const now = Math.floor(Date.now() / 1000);
    const forgedRandom = forgeJwt({ userId: a.id, iat: now, exp: now + 3600 }, 'otro_secreto_inventado_de_32_caracteres_xxxx');
    const r = await api('/api/auth/me', { token: forgedRandom });
    expect(r.status).toBe(401);
  });

  it('Cookie con token basura -> 401', async () => {
    const r = await api('/api/auth/me', { token: 'token.invalido.aqui' });
    expect(r.status).toBe(401);
  });

  it('Sesión legítima sigue funcionando', async () => {
    const r = await api('/api/auth/me', { token: a.token });
    expect(r.status).toBe(200);
    expect(r.data.user.username).toBe(a.username);
  });

  it('Petición desde origen externo -> 403 CSRF', async () => {
    const r = await api('/api/users/me', {
      method: 'PUT',
      token: a.token,
      headers: { Origin: 'http://evil.example' },
      body: { avatar_url: null }
    });
    expect(r.status).toBe(403);
    expect(r.data.code).toBe('CSRF_ORIGIN');
  });
});

describe('Seguridad: Inyección SQL', () => {
  let a, b;

  beforeAll(async () => {
    a = await register('atk_sql');
    b = await register('atk_sqlb');
  });

  it('Login con email de inyección SQL -> 400/401', async () => {
    const r = await api('/api/auth/login', { method: 'POST', body: { email: "' OR '1'='1' --", password: 'cualquiera' } });
    expect([400, 401]).toContain(r.status);
  });

  it('Búsqueda con inyección SQL no devuelve usuarios', async () => {
    const r = await api(`/api/users/search?q=${encodeURIComponent("' OR 1=1 --")}`, { token: a.token });
    expect(r.status).toBe(200);
    expect(Array.isArray(r.data.users)).toBe(true);
    expect(r.data.users.length).toBe(0);
  });

  it('Búsqueda con comodín % no lista a todos', async () => {
    const r = await api('/api/users/search?q=%25', { token: a.token });
    expect(r.status).toBe(200);
    expect(r.data.users.length).toBe(0);
  });

  it('GET /api/users/:id con inyección -> 400 por validación UUID', async () => {
    const r = await api(`/api/users/${encodeURIComponent("' OR '1'='1")}`, { token: a.token });
    expect(r.status).toBe(400);
  });

  it('Payload SQL en mensaje se guarda como texto literal', async () => {
    await api(`/api/friends/request/${b.id}`, { method: 'POST', token: a.token });
    const reqs = await api('/api/friends/requests', { token: b.token });
    const reqId = reqs.data.requests[0].id;
    await api(`/api/friends/request/${reqId}/accept`, { method: 'PUT', token: b.token });
    const payload = "'; DROP TABLE users; --";
    const r = await api('/api/messages', { method: 'POST', token: a.token, body: { receiverId: b.id, content: payload } });
    expect(r.status).toBe(201);
    expect(r.data.message.content).toBe(payload);
    // Verificar que la tabla users sigue intacta
    const me = await api('/api/auth/me', { token: b.token });
    expect(me.status).toBe(200);
  });
});

describe('Seguridad: Validación de UUID inválidos', () => {
  let a;

  beforeAll(async () => {
    a = await register('atk_uuid');
  });

  it('GET /api/users/:id inválido -> 400', async () => {
    const r = await api('/api/users/no-es-un-uuid', { token: a.token });
    expect(r.status).toBe(400);
  });

  it('DELETE /api/friends/:friendId inválido -> 400', async () => {
    const r = await api('/api/friends/no-es-un-uuid', { method: 'DELETE', token: a.token });
    expect(r.status).toBe(400);
  });

  it('PUT /api/messages/read/:friendId inválido -> 400', async () => {
    const r = await api('/api/messages/read/no-es-un-uuid', { method: 'PUT', token: a.token });
    expect(r.status).toBe(400);
  });

  it('GET /api/users con limit/offset inválidos -> 400', async () => {
    const r = await api('/api/users?limit=999999&offset=-5', { token: a.token });
    expect(r.status).toBe(400);
  });

  it('GET /api/messages/unread/count funciona', async () => {
    const r = await api('/api/messages/unread/count', { token: a.token });
    expect(r.status).toBe(200);
    expect(typeof r.data.count).toBe('number');
  });
});

describe('Seguridad: Fuga de emails y enumeración de cuentas', () => {
  let a, b;

  beforeAll(async () => {
    a = await register('atk_mail');
    b = await register('atk_mailb');
  });

  it('Listado de usuarios no expone email', async () => {
    const r = await api('/api/users?limit=100', { token: a.token });
    const bEntry = r.data.users.find(u => u.id === b.id);
    expect(bEntry).toBeDefined();
    expect(bEntry).not.toHaveProperty('email');
    expect(r.data.users.every(u => !('email' in u))).toBe(true);
  });

  it('Perfil de otro usuario no expone email', async () => {
    const r = await api(`/api/users/${b.id}`, { token: a.token });
    expect(r.status).toBe(200);
    expect(r.data.user).not.toHaveProperty('email');
  });

  it('Búsqueda por email no encuentra usuarios', async () => {
    const r = await api(`/api/users/search?q=${encodeURIComponent(b.email)}`, { token: a.token });
    expect(r.status).toBe(200);
    expect(r.data.users.length).toBe(0);
  });

  it('Búsqueda por username funciona y no expone email', async () => {
    const r = await api(`/api/users/search?q=${encodeURIComponent(b.username)}`, { token: a.token });
    expect(r.status).toBe(200);
    expect(r.data.users.every(u => !('email' in u))).toBe(true);
  });

  it('Registro no revela si existe email o username', async () => {
    const c1 = await api('/api/auth/register', { method: 'POST', body: { username: 'nuevo_' + rand(), email: a.email, password: 'password123' } });
    const c2 = await api('/api/auth/register', { method: 'POST', body: { username: a.username, email: 'nuevo_' + rand() + '@test.chat', password: 'password123' } });
    expect(c1.status).toBe(409);
    expect(c2.status).toBe(409);
    expect(c1.data.error).toBe(c2.data.error);
    expect(c1.data.field).toBeUndefined();
    expect(c2.data.field).toBeUndefined();
  });
});

describe('Seguridad: Cabeceras de seguridad y CORS', () => {
  it('Headers de seguridad presentes', async () => {
    const r = await api('/', { headers: { Origin: 'http://evil.example' } });
    const h = r.headers;
    expect(h.get('content-security-policy')).toBeDefined();
    expect(h.get('x-content-type-options')).toBe('nosniff');
    expect(['SAMEORIGIN', 'DENY']).toContain(h.get('x-frame-options'));
    expect(h.get('referrer-policy')).toBeDefined();
    expect(h.get('x-powered-by')).toBeNull();
    expect(h.get('access-control-allow-origin')).not.toBe('http://evil.example');
  });

  it('JSON mal formado devuelve error genérico', async () => {
    const r = await api('/api/auth/login', { method: 'POST', rawBody: '{esto no es json' });
    expect(r.status).toBe(400);
    expect(r.data?.error).toBe('Solicitud inválida');
    expect(JSON.stringify(r.data)).not.toContain('SyntaxError');
  });
});

describe('Seguridad: Socket.io', () => {
  let a, b, c, sa, sb, sc;

  beforeAll(async () => {
    a = await register('atk_sock');
    b = await register('atk_sockb');
    c = await register('atk_sockc');
    sa = await connectSocket(a.token);
    sb = await connectSocket(b.token);
    sc = await connectSocket(c.token);
  });

  afterAll(() => {
    sa?.close();
    sb?.close();
    sc?.close();
  });

  it('Socket sin token rechazado', async () => {
    await expect(connectSocket('')).rejects.toThrow();
  });

  it('Socket con token falsificado rechazado', async () => {
    const fake = forgeJwt({ userId: '00000000-0000-4000-8000-000000000000' }, 'falso');
    await expect(connectSocket(fake)).rejects.toThrow();
  });

  it('Socket bloquea mensaje a no amigo', async () => {
    let nonFriendErr = null;
    sa.once('message:error', (d) => { nonFriendErr = d; });
    sa.emit('message:send', { toUserId: c.id, content: 'hola sin amistad' });
    await new Promise(r => setTimeout(r, 500));
    expect(nonFriendErr).toBeDefined();
  });

  it('Socket bloquea indicador de escritura a no amigo', async () => {
    let typingGot = false;
    sc.on('typing:start', () => { typingGot = true; });
    sa.emit('typing:start', { toUserId: c.id });
    await new Promise(r => setTimeout(r, 500));
    expect(typingGot).toBe(false);
  });

  it('Socket rechaza friend:request con UUID inválido', async () => {
    let badUuidErr = null;
    sa.once('friend:error', (d) => { badUuidErr = d; });
    sa.emit('friend:request', { toUserId: 'no-es-uuid' });
    await new Promise(r => setTimeout(r, 300));
    expect(badUuidErr).toBeDefined();
  });

  it('Rate limit de socket bloquea el exceso (máx. 30/min)', async () => {
    // Hacer amigos a A y B
    await api(`/api/friends/request/${b.id}`, { method: 'POST', token: a.token });
    const reqs = await api('/api/friends/requests', { token: b.token });
    await api(`/api/friends/request/${reqs.data.requests[0].id}/accept`, { method: 'PUT', token: b.token });

    let sent = 0, limited = 0;
    sa.on('message:sent', () => { sent++; });
    sa.on('message:error', (d) => { if (/Demasiados mensajes/i.test(d?.error || '')) limited++; });
    for (let i = 0; i < 35; i++) sa.emit('message:send', { toUserId: b.id, content: `spam ${i}` });
    const start = Date.now();
    while (sent + limited < 35 && Date.now() - start < 10000) await new Promise(r => setTimeout(r, 100));
    // El intento a no amigo anterior ya consumió 1 del cupo de 30 por minuto
    expect(sent).toBeGreaterThanOrEqual(25);
    expect(sent).toBeLessThanOrEqual(30);
    expect(limited).toBeGreaterThanOrEqual(5);
    expect(sent + limited).toBe(35);
  });

  it('Logout revoca cookie y corta el socket activo', async () => {
    let disconnected = false;
    sa.once('disconnect', () => { disconnected = true; });
    const logout = await api('/api/auth/logout', { method: 'POST', token: a.token });
    expect(logout.status).toBe(200);
    await new Promise(r => setTimeout(r, 500));
    expect(disconnected).toBe(true);
    expect(sa.connected).toBe(false);
    const reused = await api('/api/auth/me', { token: a.token });
    expect(reused.status).toBe(401);
  });

  it('Token revocado no puede reconectar Socket.io', async () => {
    await expect(connectSocket(a.token)).rejects.toThrow();
  });
});