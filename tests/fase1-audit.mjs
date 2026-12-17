// ============================================
// Auditoría Fase 1: no leídos, paginación,
// entrega confiable, presencia y multi-pestaña
// Ejecutar en el contenedor: docker exec pop-app-1 node /tmp/fase1-audit.mjs
// ============================================

import { io } from 'socket.io-client';

// Los imports del código fuente son dinámicos para permitir ejecutar el test
// tanto como archivo (host o volumen) como por stdin en el contenedor
// (docker exec -i pop-app-1 node --input-type=module - < tests/fase1-audit.mjs),
// ya que el rootfs del contenedor es de solo lectura.
let reconcilePresence, query;
try {
    ({ reconcilePresence } = await import('../src/socket/handlers/presence.js'));
    ({ query } = await import('../src/config/db.js'));
} catch {
    ({ reconcilePresence } = await import('/app/src/socket/handlers/presence.js'));
    ({ query } = await import('/app/src/config/db.js'));
}

const BASE = 'http://localhost:3000';
let passed = 0, failed = 0;
const failures = [];

function ok(cond, name, extra = '') {
    if (cond) { passed++; console.log(`  ✓ ${name}`); }
    else { failed++; failures.push(name); console.log(`  ✗ ${name} ${extra}`); }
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

function emitAck(socket, event, payload, timeout = 5000) {
    return new Promise((resolve, reject) => {
        const t = setTimeout(() => reject(new Error(`timeout en ack de ${event}`)), timeout);
        socket.emit(event, payload, (res) => { clearTimeout(t); resolve(res); });
    });
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const rand = Math.random().toString(36).slice(2, 8);

async function main() {
    console.log('\n=== PREPARACIÓN: registrar A y B y hacerlos amigos ===');
    const a = await api('/api/auth/register', { method: 'POST', body: { username: `f1a_${rand}`, email: `f1a_${rand}@t.chat`, password: 'password123' } });
    const b = await api('/api/auth/register', { method: 'POST', body: { username: `f1b_${rand}`, email: `f1b_${rand}@t.chat`, password: 'password123' } });
    const tokenA = a.token, tokenB = b.token;
    const idA = a.data.user.id, idB = b.data.user.id;
    ok(!!tokenA && !!tokenB, 'A y B registrados');

    await api(`/api/friends/request/${idB}`, { method: 'POST', token: tokenA });
    const reqs = await api('/api/friends/requests', { token: tokenB });
    const requestId = reqs.data.requests.find(r => r.from_user_id === idA)?.id;
    const acc = await api(`/api/friends/request/${requestId}/accept`, { method: 'PUT', token: tokenB });
    ok(acc.status === 200, 'Amistad creada');

    console.log('\n=== 1. NO LEÍDOS Y CONVERSACIONES (B offline) ===');
    // A envía 5 mensajes con B desconectado
    for (let i = 1; i <= 5; i++) {
        const r = await api('/api/messages', { method: 'POST', token: tokenA, body: { receiverId: idB, content: `msg ${i}` } });
        if (r.status !== 201) { ok(false, `envío ${i} falló`, JSON.stringify(r.data)); }
    }
    ok(true, 'A envió 5 mensajes');

    const convA = await api('/api/messages/conversations', { token: tokenA });
    const convAofB = convA.data.conversations.find(c => c.friend.id === idB);
    ok(convAofB?.unreadCount === 0, 'A tiene 0 no leídos de B', JSON.stringify(convAofB));
    ok(convAofB?.lastMessage?.content === 'msg 5', 'Preview de A es el último mensaje', JSON.stringify(convAofB?.lastMessage));

    const convB = await api('/api/messages/conversations', { token: tokenB });
    const convBofA = convB.data.conversations.find(c => c.friend.id === idA);
    ok(convBofA?.unreadCount === 5, 'B tiene 5 no leídos de A', JSON.stringify(convBofA));
    ok(convBofA?.lastMessage?.content === 'msg 5', 'Preview de B es el último mensaje');
    ok(typeof convB.data.totalUnread === 'number' && convB.data.totalUnread === 5, 'totalUnread = 5');

    console.log('\n=== 2. PAGINACIÓN POR CURSOR ===');
    for (let i = 6; i <= 30; i++) {
        await api('/api/messages', { method: 'POST', token: tokenA, body: { receiverId: idB, content: `msg ${i}` } });
    }
    ok(true, 'A envió 25 mensajes más (total 30)');

    const p1 = await api(`/api/messages/${idA}?limit=10`, { token: tokenB });
    ok(p1.status === 200 && p1.data.messages.length === 10, 'Página 1: 10 mensajes');
    ok(p1.data.hasMore === true && !!p1.data.nextCursor, 'Página 1: hasMore y nextCursor presentes');
    ok(p1.data.messages[0].content === 'msg 21', 'Página 1: más recientes primero en la conversación (msg 21..30)', p1.data.messages[0].content);
    ok(p1.data.messages[9].content === 'msg 30', 'Página 1: último es msg 30');

    const p2 = await api(`/api/messages/${idA}?limit=10&before=${encodeURIComponent(p1.data.nextCursor)}`, { token: tokenB });
    ok(p2.status === 200 && p2.data.messages.length === 10, 'Página 2: 10 mensajes');
    const ids1 = new Set(p1.data.messages.map(m => m.id));
    const overlap = p2.data.messages.filter(m => ids1.has(m.id));
    ok(overlap.length === 0, 'Página 2: sin duplicados con página 1');
    ok(p2.data.messages[9].content === 'msg 20', 'Página 2: continúa en msg 20', p2.data.messages[9]?.content);

    const p3 = await api(`/api/messages/${idA}?limit=10&before=${encodeURIComponent(p2.data.nextCursor)}`, { token: tokenB });
    ok(p3.data.messages.length === 10 && p3.data.hasMore === false, 'Página 3: fin del historial (hasMore=false)');
    ok(p3.data.messages[0].content === 'msg 1', 'Página 3: llega hasta msg 1');

    // Cursor inválido debe rechazarse
    const badCursor = await api(`/api/messages/${idA}?limit=10&before=pestes`, { token: tokenB });
    ok(badCursor.status === 400 || badCursor.status === 404, 'Cursor inválido rechazado', `status ${badCursor.status}`);

    console.log('\n=== 3. ENTREGA CONFIABLE: IDEMPOTENCIA (REST + socket) ===');
    const clientMessageId = crypto.randomUUID();
    const send1 = await api('/api/messages', { method: 'POST', token: tokenA, body: { receiverId: idB, content: 'reintentado', clientMessageId } });
    const send2 = await api('/api/messages', { method: 'POST', token: tokenA, body: { receiverId: idB, content: 'reintentado', clientMessageId } });
    ok(send1.status === 201, 'Primer envío REST: 201');
    ok(send2.status === 200 && send2.data.message?.id === send1.data.message?.id, 'Reintento REST: 200 y mismo mensaje (sin duplicar)');

    // Socket con ack y el mismo clientMessageId
    const sockA = await connect(tokenA);
    const dupAck = await emitAck(sockA, 'message:send', { toUserId: idB, content: 'reintentado', clientMessageId });
    ok(dupAck?.ok === true && dupAck.duplicate === true && dupAck.message?.id === send1.data.message?.id, 'Reintento socket con ack: duplicate=true, mismo id', JSON.stringify(dupAck));

    const newAck = await emitAck(sockA, 'message:send', { toUserId: idB, content: 'nuevo con ack', clientMessageId: crypto.randomUUID() });
    ok(newAck?.ok === true && newAck.duplicate === false && !!newAck.message?.id, 'Envío socket nuevo: ok y confirmado', JSON.stringify(newAck));

    // Envío inválido con ack
    const errAck = await emitAck(sockA, 'message:send', { toUserId: idB, content: '' });
    ok(errAck?.ok === false && !!errAck?.error, 'Ack de error para contenido vacío', JSON.stringify(errAck));

    console.log('\n=== 4. ENTREGA Y LECTURA (eventos en vivo) ===');
    // B se conecta: los pendientes deben marcarse entregados
    const deliveredP = waitEvent(sockA, 'message:delivered', 6000);
    const sockB = await connect(tokenB);
    const delivered = await deliveredP.catch(() => null);
    ok(delivered?.fromUserId === idB && Array.isArray(delivered.messageIds) && delivered.messageIds.length > 0,
        'A recibe message:delivered al conectar B', JSON.stringify(delivered));

    // A envía un mensaje en vivo; B lo recibe y al leerlo llega message:read
    const newMsgP = waitEvent(sockB, 'message:new');
    const readP = waitEvent(sockA, 'message:read', 6000);
    await api('/api/messages', { method: 'POST', token: tokenA, body: { receiverId: idB, content: 'en vivo' } });
    const newMsg = await newMsgP.catch(() => null);
    ok(newMsg?.message?.content === 'en vivo', 'B recibe message:new en vivo');

    const markRead = await api(`/api/messages/read/${idA}`, { method: 'PUT', token: tokenB });
    ok(markRead.status === 200, 'B marca la conversación como leída');
    const readEvt = await readP.catch(() => null);
    ok(readEvt?.fromUserId === idB && !!readEvt?.readAt, 'A recibe message:read con fromUserId y readAt', JSON.stringify(readEvt));

    const convB2 = await api('/api/messages/conversations', { token: tokenB });
    const convB2ofA = convB2.data.conversations.find(c => c.friend.id === idA);
    ok(convB2ofA?.unreadCount === 0, 'Contador de B vuelve a 0 tras leer', JSON.stringify(convB2ofA?.unreadCount));

    console.log('\n=== 5. MULTI-PESTAÑA: sincronización de lectura ===');
    // Segunda pestaña de B (otra sesión/otro socket)
    const loginB2 = await api('/api/auth/login', { method: 'POST', body: { email: `f1b_${rand}@t.chat`, password: 'password123' } });
    const tokenB2 = loginB2.token;
    ok(!!tokenB2 && tokenB2 !== tokenB, 'B inicia segunda sesión (pestaña 2)');
    const sockB2 = await connect(tokenB2);

    const tab1New = waitEvent(sockB, 'message:new');
    const tab2New = waitEvent(sockB2, 'message:new');
    await api('/api/messages', { method: 'POST', token: tokenA, body: { receiverId: idB, content: 'multi-pestaña' } });
    const t1 = await tab1New.catch(() => null);
    const t2 = await tab2New.catch(() => null);
    ok(t1?.message?.content === 'multi-pestaña' && t2?.message?.content === 'multi-pestaña', 'Ambas pestañas reciben message:new');

    // Pestaña 1 lee; pestaña 2 debe recibir unread:update a 0
    const tab2Unread = waitEvent(sockB2, 'unread:update', 6000);
    await api(`/api/messages/read/${idA}`, { method: 'PUT', token: tokenB });
    const unreadEvt = await tab2Unread.catch(() => null);
    ok(unreadEvt?.friendId === idA && unreadEvt?.unreadCount === 0, 'Pestaña 2 recibe unread:update {unreadCount:0}', JSON.stringify(unreadEvt));

    console.log('\n=== 6. PRESENCIA: multi-pestaña y logout aislado ===');
    const meA = await api('/api/auth/me', { token: tokenA });
    const meB = await api('/api/auth/me', { token: tokenB });
    ok(meA.data.user.is_online === true && meB.data.user.is_online === true, 'A y B en línea con sockets activos');

    // B cierra la pestaña 1: la pestaña 2 mantiene la sesión en línea
    sockB.close();
    await sleep(600);
    const meBafterClose = await api('/api/auth/me', { token: tokenB2 });
    ok(meBafterClose.data.user.is_online === true, 'B sigue en línea tras cerrar solo una pestaña');

    // Logout de la pestaña 2: solo esa sesión se desconecta
    const statusEvt = waitEvent(sockA, 'user:status', 4000).catch(() => 'timeout');
    await api('/api/auth/logout', { method: 'POST', token: tokenB2 });
    const evt = await statusEvt;
    ok(evt === 'timeout', 'A NO recibe user:status offline por el logout de una pestaña (B sigue en línea)');
    await sleep(400);
    const meBafterLogout = await api('/api/auth/me', { token: tokenB });
    ok(meBafterLogout.data.user.is_online === true, 'Sesión restante de B sigue en línea tras logout de la otra');

    // Ahora B se desconecta del todo: sí hay transición offline
    const offlineP = waitEvent(sockA, 'user:status', 6000);
    sockB2.close();
    const offline = await offlineP.catch(() => null);
    ok(offline?.userId === idB && offline?.isOnline === false, 'A recibe user:status offline real al irse B del todo', JSON.stringify(offline));

    console.log('\n=== 7. RECONCILIACIÓN DE PRESENCIA ===');
    // Simular un usuario marcado online sin conexiones (p.ej. tras reinicio del servidor)
    const ghost = await api('/api/auth/register', { method: 'POST', body: { username: `f1g_${rand}`, email: `f1g_${rand}@t.chat`, password: 'password123' } });
    const idG = ghost.data.user.id, tokenG = ghost.token;
    const sockG = await connect(tokenG);
    sockG.close();
    await sleep(400);
    await query('UPDATE users SET is_online = TRUE WHERE id = $1', [idG]);
    await reconcilePresence();
    const meG = await api('/api/auth/me', { token: tokenG });
    ok(meG.data.user.is_online === false, 'reconcilePresence marca offline al usuario sin conexiones');

    console.log('\n=== 8. CAMBIOS DE PERFIL SINCRONIZADOS ===');
    const profileP = waitEvent(sockA, 'user:updated', 6000);
    await api('/api/users/me', { method: 'PUT', token: tokenB, body: { username: `f1b2_${rand}` } });
    const upd = await profileP.catch(() => null);
    ok(upd?.user?.id === idB && upd?.user?.username === `f1b2_${rand}`, 'A recibe user:updated con el nuevo perfil', JSON.stringify(upd));

    sockA.close();

    console.log('\n========================================');
    console.log(`RESULTADO: ${passed} pasaron, ${failed} fallaron`);
    if (failures.length) { console.log('Fallos:'); failures.forEach(f => console.log(`  ✗ ${f}`)); }
    process.exit(failed ? 1 : 0);
}

main().catch(err => { console.error('ERROR FATAL:', err); process.exit(1); });
