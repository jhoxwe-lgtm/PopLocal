// ============================================
// Friends Module - Usuarios, Solicitudes, Chats
// ============================================

import { usersApi, friendsApi, messagesApi } from './api.js';
import { socket } from './socket.js';
import { store, actions, selectors } from './state.js';
import { showToast, formatRelativeTime, getInitials, escapeHtml } from './utils.js';
import { renderMessages, updateTypingIndicator, loadMessages, syncActiveConversation } from './chat.js';

let searchDebounce = null;
let currentSearchQuery = '';
let pendingRequestTarget = null;
const outgoingRequests = new Map(); // requestId -> toUserId
let hasConnectedOnce = false;
let refreshInFlight = null;

// Actualiza el estado de amistad anidado (user.friendship) y repinta la lista
function patchFriendship(userId, patch) {
    const user = store.getState().users.find(u => u.id === userId);
    if (!user) return;
    actions.updateUser(userId, {
        friendship: { isFriend: false, requestSent: false, requestReceived: null, ...(user.friendship || {}), ...patch }
    });
}

export function initFriends() {
    // Sidebar tabs
    document.querySelectorAll('.sidebar-tab').forEach(tab => {
        tab.addEventListener('click', () => switchPanel(tab.dataset.panel));
    });

    // Users search
    const usersSearch = document.getElementById('users-search');
    usersSearch.addEventListener('input', (e) => debounceSearch(e.target.value));

    // Renderizado reactivo: cuando cambian los datos, se repinta la UI
    store.subscribe('users', () => renderUsers());
    store.subscribe('loading', () => renderUsers());
    store.subscribe('requests', () => {
        renderRequests();
        updateRequestsBadge(store.getState().requests.length);
    });
    store.subscribe('chats', () => renderChats());
    store.subscribe('unreadCounts', () => renderChats());
    store.subscribe('activeChat', () => renderChats());

    // Socket listeners para tiempo real
    setupSocketListeners();

    // Cargar datos iniciales
    loadInitialData();
}

function switchPanel(panel) {
    actions.setActivePanel(panel);

    document.querySelectorAll('.sidebar-tab').forEach(t => {
        t.classList.toggle('active', t.dataset.panel === panel);
        t.setAttribute('aria-selected', t.dataset.panel === panel);
    });

    document.querySelectorAll('.sidebar-panel').forEach(p => {
        p.classList.toggle('active', p.id === `panel-${panel}`);
        p.hidden = p.id !== `panel-${panel}`;
    });

    // Cargar datos si es necesario
    if (panel === 'users' && store.getState().users.length === 0) loadUsers();
    if (panel === 'requests' && store.getState().requests.length === 0) loadRequests();
    if (panel === 'chats' && store.getState().chats.length === 0) loadChats();
}

async function loadInitialData() {
    await Promise.all([
        loadUsers(),
        loadRequests(),
        loadChats()
    ]);
}

async function loadUsers() {
    actions.setLoading('users', true);
    try {
        const data = await usersApi.list({ limit: 100 });
        actions.setUsers(data.users);
    } catch (err) {
        showToast('Error cargando usuarios: ' + err.message, 'error');
    } finally {
        actions.setLoading('users', false);
    }
}

async function loadRequests() {
    actions.setLoading('requests', true);
    try {
        const data = await friendsApi.getRequests();
        actions.setRequests(data.requests);
        updateRequestsBadge(data.requests.length);
    } catch (err) {
        showToast('Error cargando solicitudes: ' + err.message, 'error');
    } finally {
        actions.setLoading('requests', false);
    }
}

async function loadChats() {
    actions.setLoading('chats', true);
    try {
        // Previsualizaciones, no leídos y orden salen de PostgreSQL
        const data = await messagesApi.conversations();
        actions.setConversations(data.conversations || []);
    } catch (err) {
        showToast('Error cargando chats: ' + err.message, 'error');
    } finally {
        actions.setLoading('chats', false);
    }
}

// Sincroniza el estado completo tras reconectar o volver a la pestaña
export async function refreshData() {
    if (refreshInFlight) return refreshInFlight;
    refreshInFlight = (async () => {
        await Promise.all([loadUsers(), loadRequests(), loadChats()]);
        await syncActiveConversation();
    })().finally(() => {
        refreshInFlight = null;
    });
    return refreshInFlight;
}

function debounceSearch(query) {
    clearTimeout(searchDebounce);
    currentSearchQuery = query.trim();

    searchDebounce = setTimeout(async () => {
        if (currentSearchQuery.length >= 1) {
            await searchUsers(currentSearchQuery);
        } else {
            await loadUsers();
        }
    }, 300);
}

async function searchUsers(query) {
    actions.setLoading('users', true);
    try {
        const data = await usersApi.search({ q: query, limit: 50 });
        actions.setUsers(data.users);
    } catch (err) {
        showToast('Error en búsqueda: ' + err.message, 'error');
    } finally {
        actions.setLoading('users', false);
    }
}

// ============================================
// Renderizado
// ============================================

export function renderUsers() {
    const { users, loading } = store.getState();
    const list = document.getElementById('users-list');

    if (loading.users) {
        list.innerHTML = '<div class="empty-state"><div class="spinner" style="margin:auto"></div></div>';
        return;
    }

    if (users.length === 0) {
        list.innerHTML = `
            <div class="empty-state">
                <div class="empty-state-icon">👥</div>
                <h4 class="empty-state-title">No hay usuarios</h4>
                <p class="empty-state-text">${currentSearchQuery ? 'Prueba con otra búsqueda' : 'Sé el primero en invitar a alguien'}</p>
            </div>
        `;
        return;
    }

    list.innerHTML = users.map(user => `
        <div class="user-item" data-user-id="${user.id}" role="listitem" tabindex="0">
            <div class="avatar" style="background: ${getAvatarColor(user.username)}">${getInitials(user.username)}</div>
            <div class="user-item-info">
                <div class="user-item-name">${escapeHtml(user.username)}</div>
                <div class="user-item-meta">
                    <span class="user-status">
                        <span class="user-status-dot ${user.is_online ? 'online' : ''}"></span>
                        ${user.is_online ? 'En línea' : formatRelativeTime(user.last_seen)}
                    </span>
                </div>
            </div>
            <div class="user-item-actions">
                ${renderUserActionButton(user)}
            </div>
        </div>
    `).join('');

    // Event listeners
    list.querySelectorAll('.user-item').forEach(item => {
        item.addEventListener('click', (e) => {
            if (e.target.closest('.btn')) return; // No abrir chat si clic en botón
            openChatWithUser(item.dataset.userId);
        });
        item.addEventListener('keydown', (e) => {
            if ((e.key === 'Enter' || e.key === ' ') && !e.target.closest('.btn')) {
                e.preventDefault();
                openChatWithUser(item.dataset.userId);
            }
        });
    });

    list.querySelectorAll('.btn-friend-action').forEach(btn => {
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            const userId = btn.dataset.userId;
            const action = btn.dataset.action;
            handleFriendAction(userId, action, btn);
        });
    });
}

function renderUserActionButton(user) {
    const { friendship } = user;

    if (friendship.isFriend) {
        return `<button class="btn btn-ghost btn-sm btn-friend-action" data-user-id="${user.id}" data-action="chat" title="Abrir chat" aria-label="Abrir chat con ${escapeHtml(user.username)}">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"></path></svg>
        </button>`;
    }

    if (friendship.requestSent) {
        return `<button class="btn btn-ghost btn-sm btn-friend-action" disabled title="Solicitud enviada" aria-label="Solicitud enviada a ${escapeHtml(user.username)}">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"></path></svg>
        </button>`;
    }

    if (friendship.requestReceived) {
        return `<button class="btn btn-ghost btn-sm btn-friend-action" data-user-id="${user.id}" data-action="view-request" title="Ver solicitud" aria-label="Ver solicitud de ${escapeHtml(user.username)}">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"></path></svg>
        </button>`;
    }

    return `<button class="btn btn-ghost btn-sm btn-friend-action" data-user-id="${user.id}" data-action="add" title="Agregar amigo" aria-label="Agregar a ${escapeHtml(user.username)} como amigo">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M16 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"></path><circle cx="8.5" cy="7" r="4"></circle><line x1="18" y1="11" x2="22" y2="11"></line><line x1="20" y1="9" x2="20" y2="13"></line></svg>
    </button>`;
}

export function renderRequests() {
    const { requests } = store.getState();
    const list = document.getElementById('requests-list');
    const modalList = document.getElementById('modal-requests-list');

    const render = (container) => {
        if (requests.length === 0) {
            container.innerHTML = `
                <div class="empty-state" style="padding: var(--space-8)">
                    <div class="empty-state-icon">🔔</div>
                    <h4 class="empty-state-title">Sin solicitudes</h4>
                    <p class="empty-state-text">Cuando alguien te agregue, aparecerá aquí</p>
                </div>
            `;
            return;
        }

        container.innerHTML = requests.map(req => `
            <div class="request-item" data-request-id="${req.id}">
                <div class="avatar avatar-sm" style="background: ${getAvatarColor(req.username)}">${getInitials(req.username)}</div>
                <div class="request-info">
                    <div class="request-name">${escapeHtml(req.username)}</div>
                    <div class="request-meta">${req.is_online ? '🟢 En línea' : (req.last_seen ? formatRelativeTime(req.last_seen) : 'Desconectado')}</div>
                </div>
                <div class="request-actions">
                    <button class="btn btn-primary btn-sm" data-action="accept" data-request-id="${req.id}">Aceptar</button>
                    <button class="btn btn-secondary btn-sm" data-action="reject" data-request-id="${req.id}">Rechazar</button>
                </div>
            </div>
        `).join('');

        container.querySelectorAll('[data-action="accept"]').forEach(btn => {
            btn.addEventListener('click', () => handleAcceptRequest(btn.dataset.requestId));
        });
        container.querySelectorAll('[data-action="reject"]').forEach(btn => {
            btn.addEventListener('click', () => handleRejectRequest(btn.dataset.requestId));
        });
    };

    render(list);
    if (modalList) render(modalList);
}

export function renderChats() {
    const { chats } = store.getState();
    const list = document.getElementById('chats-list');

    if (chats.length === 0) {
        list.innerHTML = `
            <div class="empty-state" style="padding: var(--space-8)">
                <div class="empty-state-icon">💬</div>
                <h4 class="empty-state-title">No hay chats</h4>
                <p class="empty-state-text">Agrega amigos para empezar a chatear</p>
            </div>
        `;
        return;
    }

    list.innerHTML = chats.map(chat => {
        const friend = chat.friend;
        const unread = selectors.getUnreadCount(friend.id);
        const isActive = store.getState().activeChat?.friendId === friend.id;
        const unreadLabel = unread > 0
            ? `, ${unread > 99 ? 'más de 99' : unread} sin leer`
            : '';

        return `
            <a href="#" class="chat-item ${isActive ? 'active' : ''}" data-friend-id="${friend.id}" role="listitem" aria-label="Abrir chat con ${escapeHtml(friend.username)}${unreadLabel}">
                <div class="chat-item-avatar">
                    <div class="avatar" style="background: ${getAvatarColor(friend.username)}">${getInitials(friend.username)}</div>
                    <span class="chat-header-status ${friend.is_online ? 'online' : ''}" aria-hidden="true"></span>
                </div>
                <div class="chat-item-info">
                    <div class="chat-item-header">
                        <span class="chat-item-name">${escapeHtml(friend.username)}</span>
                        <span class="chat-item-time">${chat.lastMessageAt ? formatRelativeTime(chat.lastMessageAt) : ''}</span>
                    </div>
                    <div class="chat-item-preview">
                        ${chat.lastMessage
                            ? `<span>${escapeHtml(chat.lastMessage)}</span>`
                            : '<span style="color: var(--text-muted)">Sin mensajes aún</span>'}
                        ${unread > 0 ? `<span class="badge badge-unread" aria-hidden="true">${unread > 99 ? '99+' : unread}</span>` : ''}
                    </div>
                </div>
            </a>
        `;
    }).join('');

    list.querySelectorAll('.chat-item').forEach(item => {
        item.addEventListener('click', (e) => {
            e.preventDefault();
            openChatWithUser(item.dataset.friendId);
        });
    });
}

// ============================================
// Acciones de amistad
// ============================================

async function handleFriendAction(userId, action, btn) {
    btn.disabled = true;

    try {
        switch (action) {
            case 'add':
                await sendFriendRequest(userId);
                break;
            case 'chat':
                openChatWithUser(userId);
                break;
            case 'view-request':
                actions.setActivePanel('requests');
                break;
        }
    } catch (err) {
        showToast(err.message, 'error');
    } finally {
        btn.disabled = false;
    }
}

async function sendFriendRequest(userId) {
    if (socket.connected) {
        // Via Socket para tiempo real (la UI se actualiza con friend:request_sent / friend:error)
        pendingRequestTarget = userId;
        socket.sendFriendRequest(userId);
        return;
    }
    // Fallback REST si el socket no está conectado
    try {
        const data = await friendsApi.sendRequest(userId);
        if (data?.request?.id) outgoingRequests.set(data.request.id, userId);
        patchFriendship(userId, { requestSent: true });
        showToast('Solicitud enviada', 'success');
    } catch (err) {
        showToast(err.message, 'error');
    }
}

async function handleAcceptRequest(requestId) {
    if (socket.connected) {
        socket.acceptFriendRequest(requestId);
        return;
    }
    try {
        const data = await friendsApi.acceptRequest(requestId);
        actions.removeRequest(requestId);
        const friend = data?.friendship?.friend;
        if (friend) applyFriendAccepted(friend);
    } catch (err) {
        showToast(err.message, 'error');
    }
}

async function handleRejectRequest(requestId) {
    if (socket.connected) {
        socket.rejectFriendRequest(requestId);
        return;
    }
    try {
        await friendsApi.rejectRequest(requestId);
        actions.removeRequest(requestId);
        showToast('Solicitud rechazada', 'info');
    } catch (err) {
        showToast(err.message, 'error');
    }
}

// Añade un amigo aceptado al store (chats + estado de amistad)
function applyFriendAccepted(friend) {
    const already = store.getState().chats.find(c => c.friend.id === friend.id);
    if (!already) {
        actions.addChat({
            friend: {
                id: friend.id,
                username: friend.username,
                avatar_url: friend.avatar_url,
                is_online: !!friend.is_online,
                last_seen: friend.last_seen || null
            },
            lastMessage: null,
            lastMessageAt: new Date().toISOString(),
            hasUnread: false
        });
    }
    patchFriendship(friend.id, { isFriend: true, requestSent: false, requestReceived: null });
    showToast(`Ahora eres amigo de ${friend.username}`, 'success');
}

// Elimina un amigo del store local (chats + estado de amistad)
export function applyFriendRemoved(friendId) {
    const wasActive = store.getState().activeChat?.friendId === friendId;
    actions.removeChat(friendId);
    patchFriendship(friendId, { isFriend: false, requestSent: false, requestReceived: null });
    if (wasActive) {
        actions.setActiveChat(null);
        showChatEmpty();
    }
}

// ============================================
// Chat
// ============================================

export function openChatWithUser(friendId) {
    const { users, chats } = store.getState();
    const userEntry = users.find(u => u.id === friendId);
    let friend = userEntry || chats.find(c => c.friend.id === friendId)?.friend;

    if (!friend) {
        showToast('Usuario no encontrado', 'error');
        return;
    }

    // Solo se puede chatear con amigos
    const isFriend = chats.some(c => c.friend.id === friendId) || userEntry?.friendship?.isFriend === true;
    if (!isFriend) {
        showToast('Primero deben ser amigos para chatear', 'info');
        return;
    }

    // Crear chat si no existe
    let chat = chats.find(c => c.friend.id === friendId);
    if (!chat) {
        chat = {
            friend,
            lastMessage: null,
            lastMessageAt: null,
            hasUnread: false
        };
        actions.addChat(chat);
    }

    actions.setActiveChat({ friendId, friendInfo: friend });
    actions.setUnreadCount(friendId, 0);

    // Cargar mensajes con paginación (la función vive en chat.js)
    loadMessages(friendId);

    // En móvil, cerrar sidebar y su fondo
    if (window.innerWidth <= 768) {
        actions.setSidebarOpen(false);
        document.getElementById('chat-sidebar')?.classList.remove('open');
        document.getElementById('sidebar-backdrop')?.classList.remove('open');
        document.getElementById('sidebar-toggle')?.setAttribute('aria-expanded', 'false');
    }

    // Mostrar chat area
    showChatArea();

    // Focus input
    setTimeout(() => document.getElementById('chat-input')?.focus(), 100);
}

function showChatArea() {
    document.getElementById('chat-empty').classList.add('hidden');
    document.getElementById('chat-empty').hidden = true;
    document.getElementById('chat-active').classList.remove('hidden');
    document.getElementById('chat-active').hidden = false;
}

function updateChatHeader(friend) {
    document.getElementById('chat-avatar').innerHTML = getInitials(friend.username);
    document.getElementById('chat-avatar').style.background = getAvatarColor(friend.username);
    document.getElementById('chat-name').textContent = friend.username;
    document.getElementById('chat-status').className = 'chat-header-status ' + (friend.is_online ? 'online' : '');
    document.getElementById('chat-status-text').textContent = friend.is_online
        ? 'En línea'
        : (friend.last_seen ? `Visto ${formatRelativeTime(friend.last_seen)}` : 'Desconectado');
}

// ============================================
// Socket Listeners
// ============================================

function setupSocketListeners() {
    // Usuario online/offline (Socket.io es la fuente de verdad)
    socket.on('user:status', ({ userId, isOnline, lastSeen }) => {
        const seenAt = lastSeen || (isOnline ? null : new Date().toISOString());
        actions.updateUser(userId, { is_online: isOnline, last_seen: seenAt });

        // Actualizar en chats también
        const { chats, activeChat } = store.getState();
        const chat = chats.find(c => c.friend.id === userId);
        if (chat) {
            const updatedFriend = { ...chat.friend, is_online: isOnline, last_seen: seenAt };
            actions.updateChat(userId, { friend: updatedFriend });
            if (activeChat?.friendId === userId) {
                actions.setActiveChat({ friendId: userId, friendInfo: updatedFriend });
                updateChatHeader(updatedFriend);
            }
        }
    });

    // Cambios de perfil sincronizados entre pestañas/dispositivos
    socket.on('user:updated', ({ user: updated }) => {
        if (!updated?.id) return;
        const me = store.getState().user;
        if (me?.id === updated.id) {
            actions.setUser({ ...me, ...updated });
            return;
        }

        const users = store.getState().users;
        if (users.some(u => u.id === updated.id)) {
            actions.updateUser(updated.id, {
                username: updated.username,
                avatar_url: updated.avatar_url
            });
        }

        const requests = store.getState().requests;
        if (requests.some(r => r.from_user_id === updated.id)) {
            actions.setRequests(requests.map(r =>
                r.from_user_id === updated.id ? { ...r, username: updated.username } : r
            ));
        }

        const { chats, activeChat } = store.getState();
        const chat = chats.find(c => c.friend.id === updated.id);
        if (chat) {
            const updatedFriend = {
                ...chat.friend,
                username: updated.username,
                avatar_url: updated.avatar_url
            };
            actions.updateChat(updated.id, { friend: updatedFriend });
            if (activeChat?.friendId === updated.id) {
                actions.setActiveChat({ friendId: updated.id, friendInfo: updatedFriend });
                updateChatHeader(updatedFriend);
            }
        }
    });

    // Solicitud enviada correctamente (confirmación del servidor)
    socket.on('friend:request_sent', ({ request }) => {
        if (request?.id) outgoingRequests.set(request.id, request.to_user_id);
        const targetId = pendingRequestTarget || request?.to_user_id;
        pendingRequestTarget = null;
        if (targetId) patchFriendship(targetId, { requestSent: true });
        showToast('Solicitud enviada', 'success');
    });

    // Error en operación de amistad
    socket.on('friend:error', ({ error }) => {
        pendingRequestTarget = null;
        showToast(error || 'Error en la operación de amistad', 'error');
    });

    // Nueva solicitud recibida
    socket.on('friend:request_received', ({ request }) => {
        actions.addRequest(request);
        if (request?.from_user_id) {
            patchFriendship(request.from_user_id, { requestReceived: request.id, requestSent: false });
        }
        showToast(`${request.fromUser?.username || 'Alguien'} quiere ser tu amigo`, 'info');
    });

    // Solicitud aceptada (yo acepté o el otro aceptó)
    socket.on('friend:request_accepted', ({ friendship }) => {
        // Eliminar la solicitud pendiente correspondiente (si existe)
        const pending = store.getState().requests.find(r => r.from_user_id === friendship.friendId);
        if (pending) actions.removeRequest(pending.id);

        applyFriendAccepted({
            id: friendship.friendId,
            username: friendship.friendUsername,
            avatar_url: friendship.friendAvatar,
            is_online: friendship.is_online ?? true
        });
    });

    // Solicitud rechazada
    socket.on('friend:request_rejected', ({ requestId }) => {
        actions.removeRequest(requestId);
        const targetId = outgoingRequests.get(requestId);
        if (targetId) {
            outgoingRequests.delete(requestId);
            patchFriendship(targetId, { requestSent: false });
        }
        showToast('Solicitud rechazada', 'info');
    });

    // Amigo eliminado (en cualquier pestaña/dispositivo)
    socket.on('friend:removed', ({ friendId }) => {
        applyFriendRemoved(friendId);
        showToast('Amistad eliminada', 'info');
    });

    // Nuevo mensaje (deduplicado por id y client_message_id en el store)
    socket.on('message:new', ({ message }) => {
        if (!message?.id) return;
        actions.addMessage(message.sender_id, message);

        // Si el chat está abierto, confirmar lectura y sincronizar con el resto
        if (store.getState().activeChat?.friendId === message.sender_id) {
            actions.markMessagesRead(message.sender_id);
            socket.markMessagesRead(message.sender_id);
        }
    });

    // El amigo leyó mis mensajes: actualizar solo los mensajes propios
    socket.on('message:read', ({ fromUserId, readAt }) => {
        if (!fromUserId) return;
        actions.markOwnMessagesRead(fromUserId, readAt);
        if (store.getState().activeChat?.friendId === fromUserId) {
            renderMessages();
        }
    });

    // Mensajes propios entregados cuando el destinatario se conectó
    socket.on('message:delivered', ({ fromUserId, deliveredAt, messageIds }) => {
        if (!fromUserId) return;
        actions.markOwnMessagesDelivered(fromUserId, deliveredAt, messageIds);
        if (store.getState().activeChat?.friendId === fromUserId) {
            renderMessages();
        }
    });

    // Contador de no leídos sincronizado entre pestañas/dispositivos
    socket.on('unread:update', ({ friendId, unreadCount }) => {
        if (!friendId || typeof unreadCount !== 'number') return;
        actions.setUnreadCount(friendId, unreadCount);
    });

    // Typing indicators
    socket.on('typing:start', ({ fromUserId }) => {
        actions.addTyping(fromUserId);
        updateTypingIndicator();
    });

    socket.on('typing:stop', ({ fromUserId }) => {
        actions.removeTyping(fromUserId);
        updateTypingIndicator();
    });

    // Al reconectar, recuperar estado real del servidor
    socket.on('connect', async () => {
        if (hasConnectedOnce) {
            await refreshData();
        }
        hasConnectedOnce = true;
    });

    // Volver a primer plano en móvil: refrescar datos sin recargar la página
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible' && store.getState().isAuthenticated) {
            refreshData();
        }
    });
}

function updateRequestsBadge(count) {
    const badges = document.querySelectorAll('#requests-badge, #requests-badge-header');
    badges.forEach(b => {
        b.textContent = count;
        b.classList.toggle('hidden', count === 0);
    });
}

function getAvatarColor(username) {
    const colors = [
        '#2563eb', '#10b981', '#f59e0b', '#ef4444',
        '#8b5cf6', '#ec4899', '#06b6d4', '#84cc16'
    ];
    let hash = 0;
    for (let i = 0; i < username.length; i++) {
        hash = username.charCodeAt(i) + ((hash << 5) - hash);
    }
    return colors[Math.abs(hash) % colors.length];
}

function showChatEmpty() {
    document.getElementById('chat-empty').classList.remove('hidden');
    document.getElementById('chat-empty').hidden = false;
    document.getElementById('chat-active').classList.add('hidden');
    document.getElementById('chat-active').hidden = true;
}