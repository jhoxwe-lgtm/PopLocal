// ============================================
// Auditoría del frontend con jsdom (runtime real)
// Uso: docker exec pop-app-1 node /tmp/frontend-audit.mjs login|chat
// ============================================
import fs from 'fs';
import { pathToFileURL } from 'url';
import { JSDOM } from 'jsdom';
import { io } from 'socket.io-client';

const BASE = 'http://localhost:3000';
const MODE = process.argv[2] || 'chat';
const JS_DIR = '/tmp/jsfront';
const HTML_DIR = '/tmp/html';

let passed = 0, failed = 0;
const failures = [];
function ok(cond, name, extra = '') {
    if (cond) { passed++; console.log(`  ✅ ${name}`); }
    else { failed++; failures.push(name); console.log(`  ❌ ${name} ${extra}`); }
}
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
async function waitFor(cond, timeout = 6000, label = 'condición') {
    const start = Date.now();
    while (Date.now() - start < timeout) {
        try { if (cond()) return true; } catch { }
        await sleep(50);
    }
    console.log(`  ⚠️  timeout esperando: ${label}`);
    return false;
}

// ---------- Cookie jar + fetch con cookies ----------
let jar = { token: '' };
const rawFetch = globalThis.fetch.bind(globalThis);
function installFetch() {
    globalThis.fetch = async (url, opts = {}) => {
        let full = String(url);
        if (full.startsWith('/')) full = BASE + full;
        const headers = new Headers(opts.headers || {});
        if (jar.token && full.startsWith(BASE)) headers.set('Cookie', `token=${jar.token}`);
        const res = await rawFetch(full, { ...opts, headers });
        const setCookies = res.headers.getSetCookie?.() || [];
        for (const c of setCookies) {
            if (c.startsWith('token=')) {
                if (c.includes('Max-Age=0') || c.startsWith('token=;')) jar.token = '';
                else jar.token = c.split(';')[0].slice('token='.length);
            }
        }
        globalThis.__TEST_TOKEN = jar.token;
        return res;
    };
}

async function apiRegister(username, email, password = 'password123') {
    const res = await rawFetch(BASE + '/api/auth/register', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, email, password })
    });
    const setCookie = res.headers.getSetCookie?.() || [];
    const c = setCookie.find(x => x.startsWith('token='));
    const body = await res.json();
    return { status: res.status, body, token: c ? c.split(';')[0].slice(6) : null };
}

// ---------- Cargar página en jsdom ----------
async function loadPage(htmlFile, path) {
    const html = fs.readFileSync(`${HTML_DIR}/${htmlFile}`, 'utf8');
    const dom = new JSDOM(html, { url: BASE + path, runScripts: 'outside-only', pretendToBeVisual: true });
    const w = dom.window;
    const g = globalThis;
    g.window = w;
    g.document = w.document;
    g.confirm = () => true;
    g.alert = () => { };
    try { Object.defineProperty(g, 'navigator', { value: w.navigator, configurable: true }); } catch { }
    g.HTMLElement = w.HTMLElement;
    g.Node = w.Node;
    g.Event = w.Event;
    g.KeyboardEvent = w.KeyboardEvent;
    g.MouseEvent = w.MouseEvent;
    g.getComputedStyle = w.getComputedStyle.bind(w);
    g.requestAnimationFrame = (cb) => setTimeout(cb, 16);
    g.cancelAnimationFrame = (id) => clearTimeout(id);
    const pageErrors = [];
    w.addEventListener('error', (e) => pageErrors.push(String(e.error || e.message)));
    process.on('unhandledRejection', (e) => pageErrors.push('unhandledRejection: ' + (e?.stack || e)));
    return { dom, w, pageErrors };
}

function fire(el, type, EventCtor = globalThis.Event, init = {}) {
    el.dispatchEvent(new window[EventCtor.name](type, { bubbles: true, cancelable: true, ...init }));
}

// ---------- MODO LOGIN ----------
async function runLogin() {
    console.log('\n=== FRONTEND: PÁGINA DE LOGIN (index.html) ===');
    installFetch();
    jar.token = '';
    globalThis.__TEST_TOKEN = '';
    const rand = Math.random().toString(36).slice(2, 7);
    const userName = `fe_login_${rand}`;
    const userEmail = `${userName}@t.chat`;
    const reg = await apiRegister(userName, userEmail);
    ok(reg.status === 201, 'Pre-registro del usuario para login');

    const { w, pageErrors } = await loadPage('index.html', '/');
    await import(pathToFileURL(`${JS_DIR}/app.js`).href);
    await sleep(150);

    ok(!!w.document.querySelector('.auth-page'), 'Página de login cargada');
    // Cambio de pestañas
    const regTab = w.document.querySelector('.auth-tab[data-tab="register"]');
    regTab.click();
    ok(!w.document.getElementById('register-form').classList.contains('hidden'), 'Tab Registrarse muestra el formulario');
    ok(w.document.getElementById('login-form').classList.contains('hidden'), 'Tab Registrarse oculta el login');
    w.document.querySelector('.auth-tab[data-tab="login"]').click();
    ok(!w.document.getElementById('login-form').classList.contains('hidden'), 'Tab Iniciar sesión vuelve al login');

    // Login con contraseña incorrecta
    jar.token = '';
    w.document.getElementById('login-email').value = userEmail;
    w.document.getElementById('login-password').value = 'incorrecta123';
    fire(w.document.getElementById('login-form'), 'submit');
    await waitFor(() => w.document.querySelectorAll('.toast.error').length > 0, 4000, 'toast de error de login');
    const errToast = w.document.querySelector('.toast.error');
    ok(!!errToast, 'Login incorrecto muestra toast de error');
    ok(!jar.token, 'Login incorrecto no crea cookie');

    // Login correcto
    w.document.getElementById('login-email').value = userEmail;
    w.document.getElementById('login-password').value = 'password123';
    fire(w.document.getElementById('login-form'), 'submit');
    await waitFor(() => !!jar.token, 5000, 'cookie tras login correcto');
    ok(!!jar.token, 'Login correcto establece cookie de sesión');
    const st = w.PopLocal.store.getState();
    ok(st.user?.username === userName, 'Store actualizado con el usuario tras login', JSON.stringify(st.user));
    await waitFor(() => w.document.querySelectorAll('.toast.success').length > 0, 3000, 'toast de bienvenida');
    ok(w.document.querySelectorAll('.toast.success').length > 0, 'Login correcto muestra toast de bienvenida');

    // Registro desde la UI
    w.document.querySelector('.auth-tab[data-tab="register"]').click();
    const rname = `fe_reg_${rand}`;
    w.document.getElementById('register-username').value = rname;
    w.document.getElementById('register-email').value = `${rname}@t.chat`;
    w.document.getElementById('register-password').value = 'password123';
    jar.token = '';
    fire(w.document.getElementById('register-form'), 'submit');
    await waitFor(() => !!jar.token && w.PopLocal.store.getState().user?.username === rname, 6000, 'registro desde UI');
    ok(w.PopLocal.store.getState().user?.username === rname, 'Registro desde la UI crea usuario y sesión', JSON.stringify(w.PopLocal.store.getState().user));
    ok(!!jar.token, 'Registro desde la UI establece cookie');

    // Validación cliente: contraseña corta
    w.document.querySelector('.auth-tab[data-tab="register"]').click();
    w.document.getElementById('register-username').value = 'ab';
    w.document.getElementById('register-email').value = 'mal';
    w.document.getElementById('register-password').value = '123';
    fire(w.document.getElementById('register-form'), 'submit');
    await sleep(150);
    ok(!w.document.getElementById('register-username-error').classList.contains('hidden'), 'Validación cliente muestra error de usuario');

    ok(pageErrors.length === 0, 'Sin errores JS en la página de login', pageErrors.join(' | '));
}

// ---------- MODO CHAT ----------
async function runChat() {
    console.log('\n=== FRONTEND: PÁGINA DE CHAT (chat.html) con Socket.io real ===');
    installFetch();
    const rand = Math.random().toString(36).slice(2, 7);
    const nameA = `fe_a_${rand}`, nameB = `fe_b_${rand}`;
    const regA = await apiRegister(nameA, `${nameA}@t.chat`);
    const regB = await apiRegister(nameB, `${nameB}@t.chat`);
    const idA = regA.body.user.id, idB = regB.body.user.id;
    const tokenA = regA.token, tokenB = regB.token;
    jar.token = tokenA;
    globalThis.__TEST_TOKEN = tokenA;

    const { w, pageErrors } = await loadPage('chat.html', '/chat.html');
    await import(pathToFileURL(`${JS_DIR}/app.js`).href);

    // Esperar inicialización
    await waitFor(() => w.PopLocal?.store.getState().user?.id === idA, 6000, 'checkAuth');
    await waitFor(() => w.PopLocal.socket.connected, 6000, 'socket conectado');
    ok(w.PopLocal.store.getState().user?.id === idA, 'checkAuth carga usuario A');
    ok(w.PopLocal.socket.connected === true, 'Socket.io conectado con la cookie httpOnly');

    // Cabecera de usuario
    await waitFor(() => w.document.getElementById('header-username').textContent === nameA, 3000, 'header usuario');
    ok(w.document.getElementById('header-username').textContent === nameA, 'Cabecera muestra el nombre de usuario');
    ok(w.document.getElementById('header-avatar').textContent.length > 0, 'Cabecera muestra avatar con iniciales');

    // Lista de usuarios
    await waitFor(() => w.document.querySelectorAll('#users-list .user-item').length >= 1, 6000, 'lista de usuarios');
    const itemB = w.document.querySelector(`#users-list .user-item[data-user-id="${idB}"]`);
    ok(!!itemB, 'Lista de usuarios muestra a B');
    ok(itemB?.querySelector('.user-status-dot.online') === null, 'B aparece desconectado antes de abrir su socket');

    // Click en no-amigo no abre chat
    itemB.click();
    await sleep(100);
    ok(w.document.getElementById('chat-active').classList.contains('hidden'), 'Click en no-amigo NO abre chat');
    ok([...w.document.querySelectorAll('.toast')].some(t => t.textContent.includes('amigos')), 'Aviso: primero deben ser amigos');

    // Conectar B por socket real
    const sockB = io(BASE, { auth: { token: tokenB }, transports: ['websocket'], reconnection: false });
    await new Promise((res, rej) => { sockB.on('connect', res); sockB.on('connect_error', rej); setTimeout(() => rej(new Error('timeout B')), 5000); });
    await waitFor(() => w.PopLocal.store.getState().users.find(u => u.id === idB)?.is_online === true, 4000, 'B online en store');
    await waitFor(() => w.document.querySelector(`#users-list .user-item[data-user-id="${idB}"] .user-status-dot.online`) !== null, 4000, 'punto online de B en lista');
    ok(w.PopLocal.store.getState().users.find(u => u.id === idB)?.is_online === true, 'A ve a B en línea en el store');
    ok(w.document.querySelector(`#users-list .user-item[data-user-id="${idB}"] .user-status-dot.online`) !== null, 'Lista de usuarios muestra a B en línea al conectarse');

    // A envía solicitud desde la UI (botón agregar)
    const addBtn = itemB.querySelector('.btn-friend-action[data-action="add"]');
    ok(!!addBtn, 'Botón Agregar amigo presente para B');
    const reqReceivedP = new Promise((resolve, reject) => {
        sockB.once('friend:request_received', resolve);
        setTimeout(() => reject(new Error('timeout friend:request_received')), 5000);
    });
    addBtn.click();
    const reqReceived = await reqReceivedP;
    const requestId = reqReceived.request.id;
    ok(!!requestId, 'B recibe solicitud de amistad en tiempo real');

    await waitFor(() => w.document.querySelector(`#users-list .user-item[data-user-id="${idB}"] .btn-friend-action`)?.disabled === true, 4000, 'estado Solicitud enviada');
    ok(w.document.querySelector(`#users-list .user-item[data-user-id="${idB}"] .btn-friend-action`)?.disabled === true, 'UI de A marca solicitud como enviada (botón deshabilitado)');

    // B acepta por socket
    sockB.emit('friend:accept', { requestId });
    await waitFor(() => !!w.document.querySelector(`#chats-list .chat-item[data-friend-id="${idB}"]`), 5000, 'chat de B en la lista');
    ok(!!w.document.querySelector(`#chats-list .chat-item[data-friend-id="${idB}"]`), 'Chat de B aparece en la lista de A');
    ok(w.document.querySelector(`#users-list .user-item[data-user-id="${idB}"] .btn-friend-action`)?.dataset.action === 'chat', 'Botón de B cambia a Chatear en la lista de usuarios');

    // Abrir chat
    w.document.querySelector(`#chats-list .chat-item[data-friend-id="${idB}"]`).click();
    await waitFor(() => !w.document.getElementById('chat-active').classList.contains('hidden'), 3000, 'chat activo visible');
    ok(!w.document.getElementById('chat-active').classList.contains('hidden'), 'Chat activo se muestra');
    ok(w.document.getElementById('chat-name').textContent === nameB, 'Cabecera del chat muestra nombre de B');
    await waitFor(() => w.document.getElementById('chat-status-text').textContent === 'En línea', 3000, 'estado En línea');
    ok(w.document.getElementById('chat-status-text').textContent === 'En línea', 'Cabecera del chat muestra En línea');
    ok(w.document.getElementById('chat-messages').textContent.includes('Sin mensajes aún'), 'Estado vacío de conversación');

    // B envía mensaje a A → aparece en vivo
    const newMsgForA = new Promise(res => sockB.once('message:sent', res));
    const readForB = new Promise(res => sockB.once('message:read', res));
    sockB.emit('message:send', { toUserId: idA, content: 'Hola A, soy B 👋' });
    await newMsgForA;
    await waitFor(() => w.document.querySelector('.message .message-bubble')?.textContent === 'Hola A, soy B 👋', 4000, 'mensaje de B en DOM');
    ok(w.document.querySelector('.message')?.textContent.includes('Hola A, soy B 👋'), 'Mensaje entrante de B aparece en tiempo real');
    ok(!w.document.querySelector('.message').classList.contains('own'), 'Mensaje de B se marca como entrante');
    // A debería confirmar lectura a B automáticamente (chat abierto)
    const readEvent = await Promise.race([readForB, sleep(1500).then(() => null)]);
    ok(readEvent?.fromUserId === idA, 'B recibe confirmación de lectura automática de A');

    // A escribe y envía desde la UI
    const input = w.document.getElementById('chat-input');
    input.value = 'Hola B, todo bien!';
    fire(input, 'input');
    ok(!w.document.getElementById('chat-send-btn').disabled, 'Botón enviar se habilita al escribir');
    const msgForB = new Promise(res => sockB.once('message:new', res));
    fire(w.document.getElementById('chat-input-form'), 'submit');
    const gotByB = await Promise.race([msgForB, sleep(3000).then(() => null)]);
    ok(gotByB?.message?.content === 'Hola B, todo bien!', 'B recibe en vivo el mensaje enviado por A desde la UI');
    await waitFor(() => w.document.querySelectorAll('.message').length === 2, 4000, 'dos mensajes en DOM');
    const bubbles = [...w.document.querySelectorAll('.message')].map(m => ({ own: m.classList.contains('own'), text: m.querySelector('.message-bubble').textContent }));
    ok(bubbles.length === 2, 'Hay 2 mensajes en el DOM', JSON.stringify(bubbles));
    ok(bubbles[0]?.text === 'Hola A, soy B 👋' && bubbles[0]?.own === false, 'Primer mensaje es el de B (entrante)');
    ok(bubbles[1]?.text === 'Hola B, todo bien!' && bubbles[1]?.own === true, 'Segundo mensaje es el de A (propio), en orden cronológico', JSON.stringify(bubbles));
    ok(w.document.getElementById('chat-input').value === '', 'Input se limpia tras enviar');
    ok(w.document.getElementById('chat-send-btn').disabled, 'Botón enviar se deshabilita tras enviar');

    // Typing indicator
    sockB.emit('typing:start', { toUserId: idA });
    await waitFor(() => w.document.getElementById('chat-typing').textContent.includes('escribiendo'), 3000, 'typing indicator');
    ok(w.document.getElementById('chat-typing').textContent.includes(nameB), 'Indicador de escritura muestra a B');
    sockB.emit('typing:stop', { toUserId: idA });
    await waitFor(() => w.document.getElementById('chat-typing').textContent === '', 3000, 'typing se limpia');
    ok(w.document.getElementById('chat-typing').textContent === '', 'Indicador de escritura desaparece');

    // Previsualización en lista de chats
    const chatPreview = w.document.querySelector(`#chats-list .chat-item[data-friend-id="${idB}"]`);
    ok(chatPreview?.textContent.includes('Hola B, todo bien!'), 'Lista de chats muestra la vista previa del último mensaje');

    // B se desconecta → estado offline en UI
    sockB.close();
    await waitFor(() => w.document.getElementById('chat-status-text').textContent.startsWith('Visto'), 5000, 'estado offline en cabecera');
    ok(w.document.getElementById('chat-status-text').textContent.startsWith('Visto'), 'Al desconectarse B, la cabecera muestra visto/offline', w.document.getElementById('chat-status-text').textContent);
    ok(w.PopLocal.store.getState().users.find(u => u.id === idB)?.is_online === false, 'Store marca a B offline');

    // Reconectar B → online
    const sockB2 = io(BASE, { auth: { token: tokenB }, transports: ['websocket'], reconnection: false });
    await new Promise((res, rej) => { sockB2.on('connect', res); sockB2.on('connect_error', rej); setTimeout(() => rej(new Error('timeout B2')), 5000); });
    await waitFor(() => w.document.getElementById('chat-status-text').textContent === 'En línea', 5000, 'B online de nuevo');
    ok(w.document.getElementById('chat-status-text').textContent === 'En línea', 'Al reconectarse B vuelve a En línea');

    // Eliminar amigo desde el botón de opciones del chat
    const removedForB = new Promise(res => sockB2.once('friend:removed', res));
    w.document.getElementById('chat-options-btn').click();
    await waitFor(() => !w.document.getElementById('chat-empty').classList.contains('hidden'), 4000, 'chat vacío tras eliminar amigo');
    ok(!w.document.getElementById('chat-empty').classList.contains('hidden'), 'Eliminar amigo vuelve al estado vacío');
    ok(w.document.querySelectorAll('#chats-list .chat-item').length === 0, 'Chat eliminado de la lista');
    ok(w.document.querySelector(`#users-list .user-item[data-user-id="${idB}"] .btn-friend-action`)?.dataset.action === 'add', 'B vuelve a tener botón Agregar');
    const removedEvent = await Promise.race([removedForB, sleep(1500).then(() => null)]);
    ok(removedEvent?.friendId === idA, 'B recibe notificación friend:removed');

    sockB2.close();
    await sleep(200);

    ok(pageErrors.length === 0, 'Sin errores JS en la página de chat', pageErrors.join(' | '));
}

// Permite inyectar el token de prueba en la conexión Socket.io (solo copia de test)
function patchSocketForTest() {
    const p = `${JS_DIR}/socket.js`;
    let s = fs.readFileSync(p, 'utf8');
    if (!s.includes('__TEST_TOKEN')) {
        s = s.replace(
            'auth: token ? { token } : {},',
            'auth: (token || globalThis.__TEST_TOKEN) ? { token: token || globalThis.__TEST_TOKEN } : {},'
        );
        fs.writeFileSync(p, s);
    }
}

async function main() {
    patchSocketForTest();
    if (MODE === 'login') await runLogin();
    else await runChat();
    console.log(`\n========================================`);
    console.log(`FRONTEND (${MODE}): ${passed} OK, ${failed} FALLOS`);
    if (failures.length) console.log('Fallos:', failures.join(' | '));
    process.exit(failed ? 1 : 0);
}

main().catch(err => { console.error('ERROR FATAL:', err); process.exit(2); });
