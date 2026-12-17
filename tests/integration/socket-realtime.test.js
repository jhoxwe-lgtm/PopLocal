// ============================================
// Tests de integración: Socket.io tiempo real
// Ejecutar: npm run test:integration
// ============================================

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { io } from 'socket.io-client';
import { query } from '../../src/config/db.js';

// URL base configurable via env (en CI usa BASE_URL_PROTOCOL, BASE_URL_HOST, BASE_URL_PORT)
const BASE = (process.env.BASE_URL_PROTOCOL && process.env.BASE_URL_HOST && process.env.BASE_URL_PORT)
  ? `${process.env.BASE_URL_PROTOCOL}://${process.env.BASE_URL_HOST}:${process.env.BASE_URL_PORT}`
  : process.env.BASE_URL || 'http://localhost:3001';

// fetch es nativo en Node 18+
const fetch = globalThis.fetch;

async function api(path, { method = 'GET', body, token } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Cookie = `token=${token}`;
  const res = await fetch(`${BASE}${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const setCookie = res.headers.getSetCookie?.() || [];
  let newToken = null;
  for (const c of setCookie) {
    if (c.startsWith('token=')) newToken = c.split(';')[0].slice('token='.length);
  }
  let data = null;
  const text = await res.text();
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: res.status, data, token: newToken };
}

function connect(token) {
  return new Promise((resolve, reject) => {
    const s = io(BASE, { auth: { token }, transports: ['websocket'], reconnection: false, timeout: 5000 });
    const t = setTimeout(() => { s.close(); reject(new Error('timeout')); }, 6000);
    s.on('connect', () => { clearTimeout(t); resolve(s); });
    s.on('connect_error', (e) => { clearTimeout(t); reject(e); });
  });
}

function waitEvent(socket, event, timeout = 5000) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`timeout esperando ${event}`)), timeout);
    socket.once(event, (data) => { clearTimeout(t); resolve(data); });
  });
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const rand = () => Math.random().toString(36).slice(2, 8);

let tokenA, tokenB, idA, idB;
let sockA, sockB;

describe('Socket.io tiempo real', () => {
  beforeAll(async () => {
    // Registrar usuarios
    const a = await api('/api/auth/register', { method: 'POST', body: { username: `sa_${rand()}`, email: `sa_${rand()}@t.chat`, password: 'password123' } });
    const b = await api('/api/auth/register', { method: 'POST', body: { username: `sb_${rand()}`, email: `sb_${rand()}@t.chat`, password: 'password123' } });
    tokenA = a.token; tokenB = b.token;
    idA = a.data.user.id; idB = b.data.user.id;
    expect(!!tokenA && !!tokenB).toBe(true);
  });

  afterAll(async () => {
    if (sockA?.connected) sockA.close();
    if (sockB?.connected) sockB.close();
  });

  describe('Autenticación Socket', () => {
    it('Token inválido rechazado', async () => {
      let rejected = false;
      try {
        const bad = io(BASE, { auth: { token: 'invalido' }, transports: ['websocket'], reconnection: false, timeout: 4000 });
        await new Promise((resolve, reject) => {
          bad.on('connect', () => { bad.close(); reject(new Error('conectó con token inválido')); });
          bad.on('connect_error', () => { bad.close(); resolve(); });
          setTimeout(() => { bad.close(); resolve(); }, 4000);
        });
        rejected = true;
      } catch { rejected = false; }
      expect(rejected).toBe(true);
    });

    it('Sin token rechazado', async () => {
      let rejectedNoToken = false;
      try {
        const bad = io(BASE, { auth: {}, transports: ['websocket'], reconnection: false, timeout: 4000 });
        await new Promise((resolve, reject) => {
          bad.on('connect', () => { bad.close(); reject(new Error('conectó sin token')); });
          bad.on('connect_error', () => { bad.close(); resolve(); });
          setTimeout(() => { bad.close(); resolve(); }, 4000);
        });
        rejectedNoToken = true;
      } catch { rejectedNoToken = false; }
      expect(rejectedNoToken).toBe(true);
    });
  });

  describe('Conexiones y estado online', () => {
    it('A y B conectados por WebSocket', async () => {
      sockA = await connect(tokenA);
      sockB = await connect(tokenB);
      expect(sockA.connected && sockB.connected).toBe(true);
    });

    it('BD marca A y B como online', async () => {
      await sleep(400);
      const meA = await api('/api/auth/me', { token: tokenA });
      const meB = await api('/api/auth/me', { token: tokenB });
      expect(meA.data.user.is_online).toBe(true);
      expect(meB.data.user.is_online).toBe(true);
    });
  });

  describe('Solicitud de amistad en tiempo real', () => {
    let requestId;

    it('B recibe friend:request_received con datos de A', async () => {
      const reqReceivedP = waitEvent(sockB, 'friend:request_received');
      const reqSentP = waitEvent(sockA, 'friend:request_sent');
      sockA.emit('friend:request', { toUserId: idB });
      const reqSent = await reqSentP;
      const reqReceived = await reqReceivedP;
      requestId = reqSent.request.id;
      expect(reqReceived.request?.fromUser?.username).toBeDefined();
      expect(requestId).toBeDefined();
    });

    it('Aceptar en tiempo real', async () => {
      const acceptedA = waitEvent(sockA, 'friend:request_accepted');
      const acceptedB = waitEvent(sockB, 'friend:request_accepted');
      sockB.emit('friend:accept', { requestId });
      const [accA, accB] = await Promise.all([acceptedA, acceptedB]);
      expect(accA.friendship?.friendId).toBe(idB);
      expect(accB.friendship?.friendId).toBe(idA);
    });
  });

  describe('Mensajería en tiempo real', () => {
    it('A envía, A recibe eco message:sent, B recibe message:new', async () => {
      const sentP = waitEvent(sockA, 'message:sent');
      const newP = waitEvent(sockB, 'message:new');
      sockA.emit('message:send', { toUserId: idB, content: 'Mensaje en vivo 🔴' });
      const sent = await sentP;
      const recv = await newP;
      expect(sent.message?.content).toBe('Mensaje en vivo 🔴');
      expect(recv.message?.content).toBe('Mensaje en vivo 🔴');
    });
  });

  describe('Typing indicator', () => {
    it('A recibe typing:start y typing:stop de B', async () => {
      const typingStartP = waitEvent(sockA, 'typing:start');
      const typingStopP = waitEvent(sockA, 'typing:stop');
      sockB.emit('typing:start', { toUserId: idA });
      const ts = await typingStartP;
      sockB.emit('typing:stop', { toUserId: idA });
      const tsp = await typingStopP;
      expect(ts.fromUserId).toBe(idB);
      expect(tsp.fromUserId).toBe(idB);
    });
  });

  describe('Leído (read receipt)', () => {
    it('A recibe message:read de B y mensaje queda con read_at en BD', async () => {
      const readP = waitEvent(sockA, 'message:read');
      sockB.emit('message:read', { fromUserId: idA });
      const rd = await readP;
      expect(rd.fromUserId).toBe(idB);
      await sleep(200);
      const hist = await api(`/api/messages/${idB}`, { token: tokenA });
      const myMsg = hist.data.messages.find(m => m.content === 'Mensaje en vivo 🔴');
      expect(myMsg?.read_at).not.toBeNull();
    });
  });

  describe('Mensaje a no-amigo rechazado', () => {
    it('Mensaje de no-amigo rechazado por socket', async () => {
      const c = await api('/api/auth/register', { method: 'POST', body: { username: `sc_${rand()}`, email: `sc_${rand()}@t.chat`, password: 'password123' } });
      const sockC = await connect(c.token);
      const errP = waitEvent(sockC, 'message:error');
      sockC.emit('message:send', { toUserId: idA, content: 'no soy amigo' });
      const err = await errP;
      expect(err.error).toBeDefined();
      sockC.close();
    });
  });

  describe('Offline en tiempo real', () => {
    it('A recibe user:status offline de B al desconectarse', async () => {
      await sleep(300);
      const offlineP = waitEvent(sockA, 'user:status', 5000);
      sockB.close();
      const off = await offlineP;
      expect(off.userId).toBe(idB);
      expect(off.isOnline).toBe(false);
    });

    it('BD marca B como offline tras desconectar', async () => {
      await sleep(300);
      const meB = await api('/api/auth/me', { token: tokenB });
      expect(meB.data.user.is_online).toBe(false);
    });

    it('A sigue online', async () => {
      const meA = await api('/api/auth/me', { token: tokenA });
      expect(meA.data.user.is_online).toBe(true);
    });
  });
});