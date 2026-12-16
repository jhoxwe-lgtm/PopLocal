// ============================================
// Auditoría del flujo de rechazo de solicitudes
// Uso: docker exec pop-app-1 node /tmp/reject-audit.mjs
// ============================================
import { io } from 'socket.io-client';

const BASE = 'http://localhost:3000';
let passed = 0, failed = 0;
const failures = [];
function ok(cond, name, extra = '') {
    if (cond) { passed++; console.log(`  ✅ ${name}`); }
    else { failed++; failures.push(name); console.log(`  ❌ ${name} ${extra}`); }
}
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const rand = Math.random().toString(36).slice(2, 7);

async function api(path, { method = 'GET', body, token } = {}) {
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers.Cookie = `token=${token}`;
    const res = await fetch(BASE + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
    const setCookie = res.headers.getSetCookie?.() || [];
    const c = setCookie.find(x => x.startsWith('token='));
    const text = await res.text();
    let data = null; try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    return { status: res.status, data, token: c ? c.split(';')[0].slice(6) : null };
}
function connect(token) {
    return new Promise((resolve, reject) => {
        const s = io(BASE, { auth: { token }, transports: ['websocket'], reconnection: false, timeout: 5000 });
        s.on('connect', () => resolve(s));
        s.on('connect_error', reject);
    });
}
function once(s, ev, ms = 4000) {
    return Promise.race([
        new Promise(res => s.once(ev, res)),
        sleep(ms).then(() => null)
    ]);
}

async function main() {
    const d = await api('/api/auth/register', { method: 'POST', body: { username: `rej_d_${rand}`, email: `rej_d_${rand}@t.chat`, password: 'password123' } });
    const e = await api('/api/auth/register', { method: 'POST', body: { username: `rej_e_${rand}`, email: `rej_e_${rand}@t.chat`, password: 'password123' } });
    const idD = d.data.user.id, idE = e.data.user.id;
    const sD = await connect(d.token), sE = await connect(e.token);
    await sleep(200);

    // D envía solicitud por socket
    const recvP = once(sE, 'friend:request_received');
    sD.emit('friend:request', { toUserId: idE });
    const recv = await recvP;
    ok(!!recv?.request?.id, 'E recibe la solicitud de D');
    const requestId = recv.request.id;

    // E la rechaza por socket
    const rejForD = once(sD, 'friend:request_rejected');
    const rejForE = once(sE, 'friend:request_rejected');
    sE.emit('friend:reject', { requestId });
    const [rD, rE] = await Promise.all([rejForD, rejForE]);
    ok(rD?.requestId === requestId, 'D recibe friend:request_rejected');
    ok(rE?.requestId === requestId, 'E recibe confirmación de rechazo');

    // No son amigos y la solicitud ya no está pendiente
    let r = await api('/api/friends', { token: d.token });
    ok(!r.data.friends.some(f => f.id === idE), 'D no tiene a E como amigo tras rechazo');
    r = await api('/api/friends/requests', { token: e.token });
    ok(!r.data.requests.some(x => x.id === requestId), 'La solicitud rechazada desaparece de pendientes');

    // Tras rechazo se puede volver a enviar (en cualquier dirección)
    r = await api(`/api/friends/request/${idD}`, { method: 'POST', token: e.token, body: {} });
    ok(r.status === 201 && r.data.request?.status === 'pending', 'Tras rechazo, E puede enviar nueva solicitud a D -> 201', `(status ${r.status})`);
    const newReqId = r.data.request.id;
    r = await api(`/api/friends/request/${newReqId}/reject`, { method: 'PUT', token: d.token, body: {} });
    ok(r.status === 200, 'D rechaza la nueva solicitud por REST -> 200');
    r = await api('/api/friends/requests', { token: e.token });
    ok(!r.data.requests.some(x => x.id === newReqId), 'Solicitud rechazada por REST desaparece de pendientes');

    // Rechazar una solicitud que no existe / ajena falla controladamente
    r = await api(`/api/friends/request/${newReqId}/reject`, { method: 'PUT', token: d.token, body: {} });
    ok(r.status === 404, 'Rechazar solicitud ya respondida -> 404', `(status ${r.status})`);

    sD.close(); sE.close();
    await sleep(200);
    console.log(`\n========================================`);
    console.log(`RECHAZO: ${passed} OK, ${failed} FALLOS`);
    if (failures.length) console.log('Fallos:', failures.join(' | '));
    process.exit(failed ? 1 : 0);
}
main().catch(err => { console.error('ERROR FATAL:', err); process.exit(2); });
