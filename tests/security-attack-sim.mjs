// ============================================
// Simulador de ataques de seguridad (REST + Socket.io)
// Ejecutar en el contenedor:
//   docker cp tests/security-attack-sim.mjs pop-app-1:/tmp/
//   docker exec pop-app-1 node /tmp/security-attack-sim.mjs
// ============================================

import { createHmac, randomBytes } from 'node:crypto';
import { io } from 'socket.io-client';

const BASE = 'http://localhost:3000';
const rand = randomBytes(4).toString('hex');
let passed = 0, failed = 0;
const failures = [];

function ok(cond, name, extra = '') {
    if (cond) { passed++; console.log(`  ✅ ${name}`); }
    else { failed++; failures.push(name); console.log(`  ❌ ${name} ${extra}`); }
}

async function api(path, { method = 'GET', body, token, headers = {}, rawBody } = {}) {
    const h = { 'Content-Type': 'application/json', ...headers };
    if (token) h.Cookie = `token=${token}`;
    const res = await fetch(BASE + path, {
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
    const username = `${tag}_${rand}`;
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
console.log('\n=== 1. Acceso sin autenticación ===');
// ============================================
{
    for (const [method, path] of [
        ['GET', '/api/users'],
        ['GET', '/api/friends'],
        ['GET', '/api/messages/unread/count'],
        ['POST', '/api/messages']
    ]) {
        const r = await api(path, { method, body: method === 'POST' ? { receiverId: '00000000-0000-4000-8000-000000000000', content: 'x' } : undefined });
        ok(r.status === 401, `${method} ${path} sin sesión -> 401`, `(dio ${r.status})`);
    }
}

// ============================================
console.log('\n=== 2. JWT falsificado / manipulado ===');
// ============================================
{
    const a = await register('atk_a');
    const now = Math.floor(Date.now() / 1000);

    // Secreto ficticio: nunca guardar secretos reales o históricos en tests.
    const oldSecret = 'test-only-rotated-secret-never-used-in-production';
    const forgedOld = forgeJwt({ userId: a.id, iat: now, exp: now + 3600 }, oldSecret);
    let r = await api('/api/auth/me', { token: forgedOld });
    ok(r.status === 401, 'JWT firmado con el secreto antiguo filtrado -> 401', `(dio ${r.status})`);

    const forgedRandom = forgeJwt({ userId: a.id, iat: now, exp: now + 3600 }, 'otro_secreto_inventado_de_32_caracteres_xxxx');
    r = await api('/api/auth/me', { token: forgedRandom });
    ok(r.status === 401, 'JWT firmado con secreto aleatorio -> 401', `(dio ${r.status})`);

    r = await api('/api/auth/me', { token: 'token.invalido.aqui' });
    ok(r.status === 401, 'Cookie con token basura -> 401', `(dio ${r.status})`);

    // Token válido de verdad
    r = await api('/api/auth/me', { token: a.token });
    ok(r.status === 200 && r.data.user.username === a.username, 'Sesión legítima sigue funcionando', `(dio ${r.status})`);

    r = await api('/api/users/me', {
        method: 'PUT',
        token: a.token,
        headers: { Origin: 'http://evil.example' },
        body: { avatar_url: null }
    });
    ok(r.status === 403 && r.data.code === 'CSRF_ORIGIN',
        'Petición autenticada desde origen externo -> 403 CSRF', `(dio ${r.status})`);
}

// ============================================
console.log('\n=== 3. Inyección SQL ===');
// ============================================
{
    const a = await register('atk_sql');
    const b = await register('atk_sqlb');

    let r = await api('/api/auth/login', { method: 'POST', body: { email: "' OR '1'='1' --", password: 'cualquiera' } });
    ok(r.status === 400 || r.status === 401, 'Login con email de inyección SQL -> 400/401', `(dio ${r.status})`);

    r = await api(`/api/users/search?q=${encodeURIComponent("' OR 1=1 --")}`, { token: a.token });
    ok(r.status === 200 && Array.isArray(r.data.users) && r.data.users.length === 0, 'Búsqueda con inyección SQL no devuelve usuarios', `(dio ${r.status}, ${r.data?.users?.length})`);

    // Comodines ILIKE escapados: "%" no debe listar a todos
    r = await api('/api/users/search?q=%25', { token: a.token });
    ok(r.status === 200 && r.data.users.length === 0, 'Búsqueda con comodín % no lista a todos', `(dio ${r.status}, ${r.data?.users?.length})`);

    r = await api(`/api/users/${encodeURIComponent("' OR '1'='1")}`, { token: a.token });
    ok(r.status === 400, 'GET /api/users/:id con inyección -> 400 por validación UUID', `(dio ${r.status})`);

    // Contenido SQL malicioso se guarda literal
    await api(`/api/friends/request/${b.id}`, { method: 'POST', token: a.token });
    const reqs = await api('/api/friends/requests', { token: b.token });
    const reqId = reqs.data.requests[0].id;
    await api(`/api/friends/request/${reqId}/accept`, { method: 'PUT', token: b.token });
    const payload = "'; DROP TABLE users; --";
    r = await api('/api/messages', { method: 'POST', token: a.token, body: { receiverId: b.id, content: payload } });
    ok(r.status === 201 && r.data.message.content === payload, 'Payload SQL en mensaje se guarda como texto literal', `(dio ${r.status})`);
    r = await api('/api/auth/me', { token: b.token });
    ok(r.status === 200, 'La tabla users sigue intacta', `(dio ${r.status})`);
}

// ============================================
console.log('\n=== 4. Validación de UUID inválidos ===');
// ============================================
{
    const a = await register('atk_uuid');
    let r = await api('/api/users/no-es-un-uuid', { token: a.token });
    ok(r.status === 400, 'GET /api/users/:id inválido -> 400', `(dio ${r.status})`);
    r = await api('/api/friends/no-es-un-uuid', { method: 'DELETE', token: a.token });
    ok(r.status === 400, 'DELETE /api/friends/:friendId inválido -> 400', `(dio ${r.status})`);
    r = await api('/api/messages/read/no-es-un-uuid', { method: 'PUT', token: a.token });
    ok(r.status === 400, 'PUT /api/messages/read/:friendId inválido -> 400', `(dio ${r.status})`);
    r = await api('/api/users?limit=999999&offset=-5', { token: a.token });
    ok(r.status === 400, 'GET /api/users con limit/offset inválidos -> 400', `(dio ${r.status})`);
    r = await api('/api/messages/unread/count', { token: a.token });
    ok(r.status === 200 && typeof r.data.count === 'number', 'GET /api/messages/unread/count funciona', `(dio ${r.status})`);
}

// ============================================
console.log('\n=== 5. Fuga de emails y enumeración de cuentas ===');
// ============================================
{
    const a = await register('atk_mail');
    const b = await register('atk_mailb');

    let r = await api('/api/users?limit=100', { token: a.token });
    const bEntry = r.data.users.find(u => u.id === b.id);
    ok(!!bEntry && !('email' in bEntry), 'Listado de usuarios no expone email', JSON.stringify(bEntry));
    ok(r.data.users.every(u => !('email' in u)), 'Ningún usuario del listado trae email');

    r = await api(`/api/users/${b.id}`, { token: a.token });
    ok(r.status === 200 && !('email' in r.data.user), 'Perfil de otro usuario no expone email', JSON.stringify(r.data.user));

    r = await api(`/api/users/search?q=${encodeURIComponent(b.email)}`, { token: a.token });
    ok(r.status === 200 && r.data.users.length === 0, 'Búsqueda por email no encuentra usuarios', `(dio ${r.data?.users?.length})`);
    r = await api(`/api/users/search?q=${encodeURIComponent(b.username)}`, { token: a.token });
    ok(r.status === 200 && r.data.users.every(u => !('email' in u)), 'Búsqueda por username funciona y no expone email');

    // Enumeración en registro: mismo mensaje exista email, usuario o ambos
    const a2 = { username: `${a.username}_x`, email: `${a.username}_x@test.chat` };
    const c1 = await api('/api/auth/register', { method: 'POST', body: { username: 'nuevo_' + rand, email: a.email, password: 'password123' } });
    const c2 = await api('/api/auth/register', { method: 'POST', body: { username: a.username, email: 'nuevo_' + rand + '@test.chat', password: 'password123' } });
    ok(c1.status === 409 && c2.status === 409 && c1.data.error === c2.data.error && !c1.data.field && !c2.data.field,
        'Registro no revela si existe email o username', `${c1.data?.error} | ${c2.data?.error}`);
    void a2;
}

// ============================================
console.log('\n=== 6. Cabeceras de seguridad y CORS ===');
// ============================================
{
    let r = await api('/', { headers: { Origin: 'http://evil.example' } });
    const h = r.headers;
    ok(!!h.get('content-security-policy'), 'CSP presente');
    ok(h.get('x-content-type-options') === 'nosniff', 'X-Content-Type-Options: nosniff');
    ok(h.get('x-frame-options') === 'SAMEORIGIN' || h.get('x-frame-options') === 'DENY', 'X-Frame-Options presente');
    ok(!!h.get('referrer-policy'), 'Referrer-Policy presente');
    ok(!h.get('x-powered-by'), 'Sin X-Powered-By');
    ok(h.get('access-control-allow-origin') !== 'http://evil.example', 'CORS no permite origen ajeno');

    // Error genérico con JSON mal formado
    r = await api('/api/auth/login', { method: 'POST', rawBody: '{esto no es json' });
    ok(r.status === 400 && r.data?.error === 'Solicitud inválida' && !JSON.stringify(r.data).includes('SyntaxError'),
        'JSON mal formado devuelve error genérico', `(status ${r.status}) ${JSON.stringify(r.data)}`);
}

// ============================================
console.log('\n=== 7. Socket.io: autenticación, permisos, límites y logout ===');
// ============================================
{
    // Sin token
    let rejected = false;
    try { const s = await connectSocket(''); s.close(); } catch { rejected = true; }
    ok(rejected, 'Socket sin token rechazado');

    // Token falsificado
    rejected = false;
    try {
        const s = await connectSocket(forgeJwt({ userId: '00000000-0000-4000-8000-000000000000' }, 'falso'));
        s.close();
    } catch { rejected = true; }
    ok(rejected, 'Socket con token falsificado rechazado');

    const a = await register('atk_sock');
    const b = await register('atk_sockb');
    const c = await register('atk_sockc');

    const sa = await connectSocket(a.token);
    const sb = await connectSocket(b.token);
    const sc = await connectSocket(c.token);

    // Mensaje a no amigo
    let nonFriendErr = null;
    sa.once('message:error', (d) => { nonFriendErr = d; });
    sa.emit('message:send', { toUserId: c.id, content: 'hola sin amistad' });
    await new Promise(r => setTimeout(r, 500));
    ok(!!nonFriendErr, 'Socket bloquea mensaje a no amigo', JSON.stringify(nonFriendErr));

    // Typing a no amigo no debe llegar
    let typingGot = false;
    sc.on('typing:start', () => { typingGot = true; });
    sa.emit('typing:start', { toUserId: c.id });
    await new Promise(r => setTimeout(r, 500));
    ok(!typingGot, 'Socket bloquea indicador de escritura a no amigo');

    // UUID inválido por socket
    let badUuidErr = null;
    sa.once('friend:error', (d) => { badUuidErr = d; });
    sa.emit('friend:request', { toUserId: 'no-es-uuid' });
    await new Promise(r => setTimeout(r, 300));
    ok(!!badUuidErr, 'Socket rechaza friend:request con UUID inválido', JSON.stringify(badUuidErr));

    // Hacer amigos a A y B
    await api(`/api/friends/request/${b.id}`, { method: 'POST', token: a.token });
    const reqs = await api('/api/friends/requests', { token: b.token });
    await api(`/api/friends/request/${reqs.data.requests[0].id}/accept`, { method: 'PUT', token: b.token });

    // Límite de 30 mensajes/min por socket
    let sent = 0, limited = 0;
    sa.on('message:sent', () => { sent++; });
    sa.on('message:error', (d) => { if (/Demasiados mensajes/i.test(d?.error || '')) limited++; });
    for (let i = 0; i < 35; i++) sa.emit('message:send', { toUserId: b.id, content: `spam ${i}` });
    const start = Date.now();
    while (sent + limited < 35 && Date.now() - start < 10000) await new Promise(r => setTimeout(r, 100));
    // El intento a no amigo anterior ya consumió 1 del cupo de 30 por minuto
    ok(sent >= 25 && sent <= 30 && limited >= 5 && sent + limited === 35,
        'Rate limit de socket bloquea el exceso (máx. 30/min)', `(enviados=${sent}, bloqueados=${limited})`);

    // Logout revoca cookie y corta el socket activo
    let disconnected = false;
    sa.once('disconnect', () => { disconnected = true; });
    const logout = await api('/api/auth/logout', { method: 'POST', token: a.token });
    ok(logout.status === 200, 'Logout responde 200', `(dio ${logout.status})`);
    await new Promise(r => setTimeout(r, 500));
    ok(disconnected && !sa.connected, 'Logout desconecta el socket activo', `(disconnected=${disconnected}, connected=${sa.connected})`);
    let reused = await api('/api/auth/me', { token: a.token });
    ok(reused.status === 401, 'Cookie reutilizada tras logout -> 401', `(dio ${reused.status})`);

    // Sesión revocada tampoco permite nueva conexión socket
    rejected = false;
    try { const s = await connectSocket(a.token); s.close(); } catch { rejected = true; }
    ok(rejected, 'Token revocado no puede reconectar Socket.io');

    sb.close(); sc.close();
}

// ============================================
console.log(`\n${'='.repeat(50)}`);
console.log(`RESULTADO: ${passed} correctos, ${failed} fallos`);
if (failures.length) console.log('Fallos:', failures.join(' | '));
process.exit(failed === 0 ? 0 : 1);
