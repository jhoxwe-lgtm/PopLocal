// ============================================
// PopLocal - Main App Entry Point
// ============================================

import { initAuth, logout } from './auth.js';
import { initFriends, renderUsers, renderRequests, renderChats, openChatWithUser } from './friends.js';
import { initChat, renderMessages, updateTypingIndicator } from './chat.js';
import { socket } from './socket.js';
import { store, actions, selectors } from './state.js';
import { showToast, getInitials, getAvatarColor } from './utils.js';
import { authApi } from './api.js';

// Detectar página
const isAuthPage = document.body.classList.contains('auth-page');
const isChatPage = document.getElementById('chat-app') !== null;

// ============================================
// AUTH PAGE
// ============================================
if (isAuthPage) {
    initAuth();
    // Si ya hay sesión activa, ir directamente al chat
    authApi.me()
        .then(() => { window.location.href = '/chat.html'; })
        .catch(() => { /* sin sesión: permanecer en login */ });
}

// ============================================
// CHAT PAGE
// ============================================
if (isChatPage) {
    initializeApp();
}

async function initializeApp() {
    setupViewportHeight();

    // Verificar autenticación
    const authenticated = await checkAuth();
    if (!authenticated) {
        window.location.href = '/';
        return;
    }

    // Renderizar datos del usuario en la cabecera
    renderHeaderUser();

    // Inicializar módulos
    initFriends();
    initChat();

    // UI Event Listeners
    setupUIListeners();

    // Conectar Socket.io
    await connectSocket();

    // Render inicial
    renderUsers();
    renderRequests();
    renderChats();

    // Manejar visibilidad para typing/online
    setupVisibilityHandlers();
}

async function checkAuth() {
    try {
        const data = await authApi.me();
        actions.setUser(data.user);
        return true;
    } catch (err) {
        return false;
    }
}

function renderHeaderUser() {
    const user = store.getState().user;
    if (!user) return;
    const avatarEl = document.getElementById('header-avatar');
    const nameEl = document.getElementById('header-username');
    if (avatarEl) {
        avatarEl.textContent = getInitials(user.username);
        avatarEl.style.background = getAvatarColor(user.username);
    }
    if (nameEl) nameEl.textContent = user.username;
}

async function connectSocket() {
    try {
        // La cookie JWT es httpOnly (no legible por JS): el servidor la lee
        // directamente del handshake de Socket.io.
        await socket.connect();
        console.log('✅ Socket conectado');
    } catch (err) {
        console.error('Socket connection failed:', err);
        showToast('Error de conexión en tiempo real', 'error');
    }
}

function setupUIListeners() {
    // Sidebar toggle (mobile)
    const sidebarToggle = document.getElementById('sidebar-toggle');
    const sidebar = document.getElementById('chat-sidebar');
    const sidebarBackdrop = document.getElementById('sidebar-backdrop');

    const setSidebar = (open) => {
        actions.setSidebarOpen(open);
        sidebar.classList.toggle('open', open);
        sidebarBackdrop?.classList.toggle('open', open);
        sidebarToggle.setAttribute('aria-expanded', String(open));
    };

    sidebarToggle.addEventListener('click', () => setSidebar(!store.getState().sidebarOpen));
    sidebarBackdrop?.addEventListener('click', () => setSidebar(false));

    // Cerrar sidebar al click fuera (mobile)
    document.addEventListener('click', (e) => {
        if (window.innerWidth <= 768 && store.getState().sidebarOpen) {
            if (!sidebar.contains(e.target) && !sidebarToggle.contains(e.target) && e.target !== sidebarBackdrop) {
                setSidebar(false);
            }
        }
    });

    // En móvil, abrir la barra lateral al entrar para ver usuarios/chats de inmediato
    if (window.innerWidth <= 768) {
        setSidebar(true);
    }

    // User menu dropdown
    const userMenuBtn = document.getElementById('user-menu-btn');
    const userDropdown = document.getElementById('user-dropdown');
    userMenuBtn.addEventListener('click', () => {
        const open = !store.getState().userMenuOpen;
        actions.setUserMenuOpen(open);
        userDropdown.classList.toggle('open', open);
        userMenuBtn.setAttribute('aria-expanded', open);
    });

    // Cerrar dropdown al click fuera
    document.addEventListener('click', (e) => {
        if (store.getState().userMenuOpen && !userMenuBtn.contains(e.target) && !userDropdown.contains(e.target)) {
            actions.setUserMenuOpen(false);
            userDropdown.classList.remove('open');
            userMenuBtn.setAttribute('aria-expanded', 'false');
        }
    });

    // Dropdown actions
    document.getElementById('user-dropdown').addEventListener('click', (e) => {
        const action = e.target.closest('[data-action]')?.dataset.action;
        if (action === 'logout') {
            logout();
        } else if (action === 'profile') {
            const user = store.getState().user;
            if (user) showToast(`Perfil: ${user.username} (${user.email})`, 'info');
            actions.setUserMenuOpen(false);
            userDropdown.classList.remove('open');
            userMenuBtn.setAttribute('aria-expanded', 'false');
        }
    });

    // Requests modal (mobile)
    const requestsTab = document.querySelector('[data-panel="requests"]');
    const requestsModal = document.getElementById('requests-modal');
    const requestsModalClose = document.getElementById('requests-modal-close');

    if (window.innerWidth <= 768) {
        requestsTab.addEventListener('click', (e) => {
            if (store.getState().requests.length > 0) {
                e.preventDefault();
                requestsModal.classList.remove('hidden');
                requestsModal.hidden = false;
            }
        });
    }

    requestsModalClose.addEventListener('click', () => {
        requestsModal.classList.add('hidden');
        requestsModal.hidden = true;
    });

    requestsModal.addEventListener('click', (e) => {
        if (e.target === requestsModal) {
            requestsModal.classList.add('hidden');
            requestsModal.hidden = true;
        }
    });

    // Keyboard shortcuts
    document.addEventListener('keydown', (e) => {
        // Escape cierra modales/dropdowns
        if (e.key === 'Escape') {
            if (store.getState().userMenuOpen) {
                actions.setUserMenuOpen(false);
                userDropdown.classList.remove('open');
                userMenuBtn.setAttribute('aria-expanded', 'false');
            }
            if (!requestsModal.hidden) {
                requestsModal.classList.add('hidden');
                requestsModal.hidden = true;
            }
            if (store.getState().sidebarOpen) {
                setSidebar(false);
            }
        }

        // Ctrl/Cmd + K para buscar usuarios
        if ((e.ctrlKey || e.metaKey) && e.key === 'k') {
            e.preventDefault();
            document.getElementById('users-search')?.focus();
        }

        // Ctrl/Cmd + Enter para enviar mensaje
        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
            const input = document.getElementById('chat-input');
            if (document.activeElement === input) {
                const form = document.getElementById('chat-input-form');
                form.requestSubmit();
            }
        }
    });

    // Window resize
    window.addEventListener('resize', () => {
        if (window.innerWidth > 768) {
            setSidebar(false);
        }
    });
}

// Ajusta la altura de la app a la parte visible real (barra de direcciones y teclado móvil)
function setupViewportHeight() {
    const update = () => {
        const height = window.visualViewport?.height || window.innerHeight;
        if (height) document.documentElement.style.setProperty('--app-height', `${Math.round(height)}px`);
    };

    update();
    window.addEventListener('resize', update);
    window.addEventListener('orientationchange', update);
    if (window.visualViewport) {
        window.visualViewport.addEventListener('resize', update);
        window.visualViewport.addEventListener('scroll', update);
    }

    // Al enfocar el campo de mensaje en móvil, mantener visible el final del chat
    document.addEventListener('focusin', (e) => {
        if (e.target?.id === 'chat-input') {
            setTimeout(() => {
                const box = document.getElementById('chat-messages');
                if (box) box.scrollTop = box.scrollHeight;
            }, 250);
        }
    });
}

function setupVisibilityHandlers() {
    let visibilityTimer = null;

    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') {
            // Usuario volvió a la pestaña
            socket.setActive();
            clearTimeout(visibilityTimer);
        } else {
            // Usuario cambió de pestaña
            visibilityTimer = setTimeout(() => {
                // Opcional: marcar como away después de un tiempo
            }, 30000);
        }
    });

    // Heartbeat cada 30s para mantener conexión viva
    setInterval(() => {
        if (socket.connected) {
            socket.emit('user:heartbeat');
        }
    }, 30000);
}

// ============================================
// Exponer funciones globalmente para debugging
// ============================================
if (typeof window !== 'undefined') {
    window.PopLocal = {
        store,
        actions,
        selectors,
        socket,
        showToast
    };
}

console.log('🚀 PopLocal inicializado');