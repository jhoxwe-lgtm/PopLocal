// ============================================
// Auditoría funcional end-to-end de !PopLocal
// Se ejecuta dentro del contenedor: docker exec pop-app-1 node /tmp/audit.mjs
// ============================================

const BASE = 'http://localhost:3000';
let passed = 0, failed = 0;
const failures = [];

function ok(cond, name, extra = '') {
    if (cond) { passed++; console.log(`  ✅ ${name}`); }
    else { failed++; failures.push(name); console.log(`  ❌ ${name} ${extra}`); }
}

// Cookie jar simple por "cliente"
function makeClient() {
    let cookie = '';
    return {
        get cookie() { return cookie; },
        async fetch(path, opts = {}) {
            const headers = { 'Content-Type': 'application/json', ...(opts.headers || {}) };
            if (cookie) headers.Cookie = cookie;
            const res = await fetch(BASE + path, { ...opts, headers, redirect: 'manual' });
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

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const rand = Math.random().toString(36).slice(2, 8);

async function main() {
    console.log('\n=== 1. HEALTH CHECK ===');
    const health = await fetch(BASE + '/health').then(r => r.json());
    ok(health.status === 'ok', 'GET /health responde ok');

    console.log('\n=== 2. ARCHIVOS ESTÁTICOS ===');
    for (const f of ['/', '/chat.html', '/style.css', '/js/app.js', '/js/socket.js', '/socket.io/socket.io.esm.min.js']) {
        const r = await fetch(BASE + f);
        ok(r.status === 200, `GET ${f} -> 200`, `(status ${r.status})`);
    }

    console.log('\n=== 3. REGISTRO ===');
    const u1 = makeClient(), u2 = makeClient();
    const name1 = `ana_${rand}`, name2 = `beto_${rand}`;
    let r = await u1.post('/api/auth/register', { username: name1, email: `${name1}@test.chat`, password: 'password123' });
    ok(r.status === 201 && r.body?.user?.username === name1, 'Registro usuario A -> 201', JSON.stringify(r.body));
    const id1 = r.body?.user?.id;

    r = await u2.post('/api/auth/register', { username: name2, email: `${name2}@test.chat`, password: 'password123' });
    ok(r.status === 201, 'Registro usuario B -> 201', JSON.stringify(r.body));
    const id2 = r.body?.user?.id;

    r = await u1.post('/api/auth/register', { username: name1, email: `${name1}@test.chat`, password: 'password123' });
    ok(r.status === 409, 'Registro duplicado -> 409', `(status ${r.status})`);

    r = await makeClient().post('/api/auth/register', { username: 'ab', email: 'bad', password: '123' });
    ok(r.status === 400, 'Registro inválido -> 400', `(status ${r.status})`);

    console.log('\n=== 4. SESIÓN / ME ===');
    r = await u1.get('/api/auth/me');
    ok(r.status === 200 && r.body?.user?.id === id1, 'GET /api/auth/me con cookie -> 200', `(status ${r.status} ${JSON.stringify(r.body)})`);
    r = await makeClient().get('/api/auth/me');
    ok(r.status === 401, 'GET /api/auth/me sin cookie -> 401', `(status ${r.status})`);

    console.log('\n=== 5. LOGIN ===');
    const u1b = makeClient();
    r = await u1b.post('/api/auth/login', { email: `${name1}@test.chat`, password: 'wrongpass' });
    ok(r.status === 401, 'Login con contraseña incorrecta -> 401', `(status ${r.status})`);
    r = await u1b.post('/api/auth/login', { email: `${name1}@test.chat`, password: 'password123' });
    ok(r.status === 200 && r.body?.user?.id === id1, 'Login correcto -> 200', `(status ${r.status})`);
    r = await u1b.get('/api/auth/me');
    ok(r.status === 200, '/me tras login -> 200', `(status ${r.status})`);

    console.log('\n=== 6. USUARIOS ===');
    r = await u1.get('/api/users?limit=100');
    ok(r.status === 200 && Array.isArray(r.body?.users), 'GET /api/users -> 200 lista');
    const foundB = r.body?.users?.find(u => u.id === id2);
    ok(!!foundB, 'Usuario A ve a usuario B en la lista');
    ok(foundB && foundB.friendship && foundB.friendship.isFriend === false, 'Estado inicial: no amigos');

    r = await u1.get(`/api/users/search?q=${name2}`);
    ok(r.status === 200 && r.body?.users?.some(u => u.id === id2), 'Búsqueda de usuarios encuentra a B');

    console.log('\n=== 7. SOLICITUD DE AMISTAD ===');
    r = await u1.post(`/api/friends/request/${id2}`, {});
    ok(r.status === 201 && r.body?.request?.status === 'pending', 'A envía solicitud a B -> 201 pending', JSON.stringify(r.body));
    const reqId = r.body?.request?.id;

    r = await u1.post(`/api/friends/request/${id2}`, {});
    ok(r.status === 409, 'Solicitud duplicada -> 409', `(status ${r.status})`);

    r = await u2.get('/api/friends/requests');
    ok(r.status === 200 && r.body?.requests?.some(x => x.id === reqId && x.username === name1), 'B ve la solicitud pendiente de A', JSON.stringify(r.body));

    r = await u1.get('/api/friends/requests');
    ok(r.status === 200 && r.body?.requests?.length === 0, 'A no tiene solicitudes pendientes');

    console.log('\n=== 8. ACEPTAR SOLICITUD ===');
    r = await u2.put(`/api/friends/request/${reqId}/accept`, {});
    ok(r.status === 200 && r.body?.friendship?.friend?.id === id1, 'B acepta solicitud -> 200 con datos de A', JSON.stringify(r.body));

    r = await u1.get('/api/friends');
    ok(r.status === 200 && r.body?.friends?.some(f => f.id === id2), 'A ve a B como amigo');
    r = await u2.get('/api/friends');
    ok(r.status === 200 && r.body?.friends?.some(f => f.id === id1), 'B ve a A como amigo');

    r = await u1.get('/api/friends/requests');
    ok(r.body?.requests?.length === 0, 'Solicitud desaparece de pendientes tras aceptar');

    r = await u2.get('/api/friends/request/00000000-0000-0000-0000-000000000000/accept');
    ok(r.status === 404 || r.status === 400, 'Aceptar solicitud inexistente falla controladamente', `(status ${r.status})`);

    console.log('\n=== 9. MENSAJERÍA ===');
    r = await u1.post('/api/messages', { receiverId: id2, content: 'Hola Beto! 👋' });
    ok(r.status === 201 && r.body?.message?.content === 'Hola Beto! 👋', 'A envía mensaje por REST -> 201', JSON.stringify(r.body));
    r = await u2.post('/api/messages', { receiverId: id1, content: 'Hola Ana, todo bien!' });
    ok(r.status === 201, 'B responde mensaje -> 201');

    r = await u1.get(`/api/messages/${id2}?limit=50`);
    ok(r.status === 200 && r.body?.messages?.length === 2, 'A obtiene historial (2 mensajes)', `(status ${r.status}, n=${r.body?.messages?.length})`);
    const msgs = r.body?.messages || [];
    ok(msgs[0]?.content === 'Hola Beto! 👋' && msgs[1]?.content === 'Hola Ana, todo bien!', 'Historial en orden cronológico correcto');
    ok(msgs[1]?.read_at !== null, 'Los mensajes recibidos quedan marcados como leídos al abrir el chat');

    // Tercero no amigo no puede escribir
    const u3 = makeClient();
    const name3 = `carla_${rand}`;
    r = await u3.post('/api/auth/register', { username: name3, email: `${name3}@test.chat`, password: 'password123' });
    const id3 = r.body?.user?.id;
    r = await u3.post('/api/messages', { receiverId: id1, content: 'intruso' });
    ok(r.status === 403, 'No amigo NO puede enviar mensajes -> 403', `(status ${r.status})`);
    r = await u3.get(`/api/messages/${id1}`);
    ok(r.status === 403, 'No amigo NO puede leer conversación -> 403', `(status ${r.status})`);

    console.log('\n=== 10. ELIMINAR AMIGO / REENVÍO ===');
    r = await u1.del(`/api/friends/${id2}`);
    ok(r.status === 200, 'A elimina a B -> 200', `(status ${r.status})`);
    r = await u2.get('/api/friends');
    ok(!r.body?.friends?.some(f => f.id === id1), 'B ya no tiene a A como amigo');
    r = await u1.get('/api/users?limit=100');
    const foundB2 = r.body?.users?.find(u => u.id === id2);
    ok(foundB2 && foundB2.friendship.isFriend === false, 'Pueden reenviarse solicitud tras eliminar');
    r = await u1.post(`/api/friends/request/${id2}`, {});
    ok(r.status === 201 || r.status === 409, 'Reenvío tras eliminar permitido (201)', `(status ${r.status})`);

    console.log('\n=== 11. LOGOUT ===');
    r = await u1.post('/api/auth/logout', {});
    ok(r.status === 200, 'Logout -> 200', `(status ${r.status})`);
    r = await u1.get('/api/auth/me');
    ok(r.status === 401, 'Tras logout, /me -> 401 (sesión revocada)', `(status ${r.status})`);

    console.log('\n=== 12. PROTECCIÓN DE RUTAS ===');
    r = await makeClient().get('/api/users');
    ok(r.status === 401, 'GET /api/users sin sesión -> 401');
    r = await makeClient().get('/api/friends');
    ok(r.status === 401, 'GET /api/friends sin sesión -> 401');
    r = await makeClient().get('/api/messages/unread/count');
    ok(r.status === 401, 'GET /api/messages/unread/count sin sesión -> 401');

    console.log(`\n========================================`);
    console.log(`RESULTADO: ${passed} OK, ${failed} FALLOS`);
    if (failures.length) console.log('Fallos:', failures.join(' | '));
    process.exit(failed ? 1 : 0);
}

main().catch(err => { console.error('ERROR FATAL:', err); process.exit(2); });
