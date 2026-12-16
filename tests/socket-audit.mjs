// ============================================
// Auditoría de tiempo real (Socket.io)
// Ejecutar en el contenedor: docker exec pop-app-1 node /tmp/socket-audit.mjs
// ============================================

import { io } from 'socket.io-client';

const BASE = 'http://localhost:3000';
let passed = 0, failed = 0;
const failures = [];

function ok(cond, name, extra = '') {
    if (cond) { passed++; console.log(`  ✅ ${name}`); }
    else { failed++; failures.push(name); console.log(`  ❌ ${name} ${extra}`); }
}

async function api(path, { method = 'GET', body, token } = {}) {
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers.Cookie = `token=${token}`;
    const res = await fetch(BASE + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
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
const rand = Math.random().toString(36).slice(2, 8);

async function main() {
    console.log('\n=== PREPARACIÓN: registrar A y B ===');
    const a = await api('/api/auth/register', { method: 'POST', body: { username: `sa_${rand}`, email: `sa_${rand}@t.chat`, password: 'password123' } });
    const b = await api('/api/auth/register', { method: 'POST', body: { username: `sb_${rand}`, email: `sb_${rand}@t.chat`, password: 'password123' } });
    const tokenA = a.token, tokenB = b.token;
    const idA = a.data.user.id, idB = b.data.user.id;
    ok(!!tokenA && !!tokenB, 'Usuarios A y B registrados con token');

    console.log('\n=== 1. AUTENTICACIÓN SOCKET ===');
    // Token inválido debe rechazarse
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
    ok(rejected, 'Token inválido rechazado por Socket.io');

    // Sin token debe rechazarse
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
    ok(rejectedNoToken, 'Sin token rechazado por Socket.io');

    console.log('\n=== 2. CONEXIONES Y ESTADO ONLINE ===');
    const sockA = await connect(tokenA);
    const sockB = await connect(tokenB);
    ok(sockA.connected && sockB.connected, 'A y B conectados por WebSocket');

    await sleep(400);
    let meA = await api('/api/auth/me', { token: tokenA });
    let meB = await api('/api/auth/me', { token: tokenB });
    ok(meA.data.user.is_online === true, 'BD marca A como online');
    ok(meB.data.user.is_online === true, 'BD marca B como online');

    console.log('\n=== 3. SOLICITUD DE AMISTAD EN TIEMPO REAL (por socket) ===');
    const reqReceivedP = waitEvent(sockB, 'friend:request_received');
    const reqSentP = waitEvent(sockA, 'friend:request_sent');
    sockA.emit('friend:request', { toUserId: idB });
    const reqSent = await reqSentP;
    const reqReceived = await reqReceivedP;
    const requestId = reqSent.request.id;
    ok(reqReceived.request?.fromUser?.username === `sa_${rand}`, 'B recibe friend:request_received con datos de A');
    ok(!!requestId, 'A recibe confirmación friend:request_sent');

    console.log('\n=== 4. ACEPTAR EN TIEMPO REAL ===');
    const acceptedA = waitEvent(sockA, 'friend:request_accepted');
    const acceptedB = waitEvent(sockB, 'friend:request_accepted');
    sockB.emit('friend:accept', { requestId });
    const [accA, accB] = await Promise.all([acceptedA, acceptedB]);
    ok(accA.friendship?.friendId === idB && accA.friendship?.friendUsername === `sb_${rand}`, 'A recibe friend:request_accepted con friendUsername correcto', JSON.stringify(accA));
    ok(accB.friendship?.friendId === idA && accB.friendship?.friendUsername === `sa_${rand}`, 'B recibe friend:request_accepted con friendUsername correcto', JSON.stringify(accB));

    console.log('\n=== 5. MENSAJERÍA EN TIEMPO REAL ===');
    const sentP = waitEvent(sockA, 'message:sent');
    const newP = waitEvent(sockB, 'message:new');
    sockA.emit('message:send', { toUserId: idB, content: 'Mensaje en vivo 🔴' });
    const sent = await sentP;
    const recv = await newP;
    ok(sent.message?.content === 'Mensaje en vivo 🔴' && sent.message?.sender_id === idA, 'A recibe eco message:sent');
    ok(recv.message?.content === 'Mensaje en vivo 🔴' && recv.message?.sender_id === idA, 'B recibe message:new en vivo');

    console.log('\n=== 6. TYPING INDICATOR ===');
    const typingStartP = waitEvent(sockA, 'typing:start');
    const typingStopP = waitEvent(sockA, 'typing:stop');
    sockB.emit('typing:start', { toUserId: idA });
    const ts = await typingStartP;
    sockB.emit('typing:stop', { toUserId: idA });
    const tsp = await typingStopP;
    ok(ts.fromUserId === idB, 'A recibe typing:start de B');
    ok(tsp.fromUserId === idB, 'A recibe typing:stop de B');

    console.log('\n=== 7. LEÍDO (READ RECEIPT) ===');
    const readP = waitEvent(sockA, 'message:read');
    sockB.emit('message:read', { fromUserId: idA });
    const rd = await readP;
    ok(rd.fromUserId === idB, 'A recibe message:read de B');
    await sleep(200);
    const hist = await api(`/api/messages/${idB}`, { token: tokenA });
    const myMsg = hist.data.messages.find(m => m.content === 'Mensaje en vivo 🔴');
    ok(!!myMsg?.read_at, 'Mensaje de A quedó con read_at en BD');

    console.log('\n=== 8. MENSAJE A NO AMIGO RECHAZADO ===');
    const c = await api('/api/auth/register', { method: 'POST', body: { username: `sc_${rand}`, email: `sc_${rand}@t.chat`, password: 'password123' } });
    const sockC = await connect(c.token);
    const errP = waitEvent(sockC, 'message:error');
    sockC.emit('message:send', { toUserId: idA, content: 'no soy amigo' });
    const err = await errP;
    ok(!!err.error, 'Mensaje de no-amigo rechazado por socket', JSON.stringify(err));
    sockC.close();

    console.log('\n=== 9. OFFLINE EN TIEMPO REAL ===');
    await sleep(300);
    const offlineP = waitEvent(sockA, 'user:status', 5000);
    sockB.close();
    const off = await offlineP;
    ok(off.userId === idB && off.isOnline === false, 'A recibe user:status offline de B al desconectarse');
    await sleep(300);
    meB = await api('/api/auth/me', { token: tokenB });
    ok(meB.data.user.is_online === false, 'BD marca B como offline tras desconectar');

    // A sigue online
    meA = await api('/api/auth/me', { token: tokenA });
    ok(meA.data.user.is_online === true, 'A sigue online');

    sockA.close();
    await sleep(300);

    console.log(`\n========================================`);
    console.log(`RESULTADO SOCKET: ${passed} OK, ${failed} FALLOS`);
    if (failures.length) console.log('Fallos:', failures.join(' | '));
    process.exit(failed ? 1 : 0);
}

main().catch(err => { console.error('ERROR FATAL:', err); process.exit(2); });
