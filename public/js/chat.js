// ============================================
// Chat Module - Mensajes, Input, Typing, Paginación y Reintentos
// ============================================

import { socket } from './socket.js';
import { store, actions, selectors } from './state.js';
import {
    formatTime,
    formatRelativeTime,
    escapeHtml,
    getInitials,
    getAvatarColor,
    autoResizeTextarea,
    showToast,
    generateId
} from './utils.js';
import { messagesApi, friendsApi } from './api.js';
import { applyFriendRemoved } from './friends.js';

let typingTimeout = null;
let activeFriendId = null;
// Modo de scroll pendiente para el próximo render:
// { mode: 'bottom' } | { mode: 'preserve', prevHeight, prevTop }
let pendingScroll = null;
// Token por intento de envío para ignorar callbacks de intentos antiguos
const sendTokens = new Map();
const MAX_MESSAGE_LENGTH = 5000;

export function initChat() {
    // Input form
    const form = document.getElementById('chat-input-form');
    const input = document.getElementById('chat-input');
    const messagesContainer = document.getElementById('chat-messages');

    form.addEventListener('submit', handleSendMessage);
    input.addEventListener('input', () => {
        autoResizeTextarea(input);
        updateSendButton();
        handleTyping();
    });
    input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            handleSendMessage(e);
        }
    });

    // Auto-resize inicial
    autoResizeTextarea(input);

    // Delegación de clics en el historial (cargar anteriores / reintentar / recargar)
    messagesContainer.addEventListener('click', (e) => {
        const olderBtn = e.target.closest('[data-action="load-older"]');
        if (olderBtn) {
            loadOlderMessages();
            return;
        }
        const retryBtn = e.target.closest('[data-action="retry"]');
        if (retryBtn) {
            const clientId = retryBtn.dataset.clientId;
            retryMessageFromUi(clientId);
            return;
        }
        const reloadBtn = e.target.closest('[data-action="reload-messages"]');
        if (reloadBtn && activeFriendId) {
            loadMessages(activeFriendId);
        }
    });

    // Carga automática al llegar arriba del historial
    messagesContainer.addEventListener('scroll', () => {
        if (!activeFriendId) return;
        const meta = selectors.getMessageMeta(activeFriendId);
        if (!meta.hasMore || meta.loadingOlder || !meta.nextCursor) return;
        if (messagesContainer.scrollTop <= 80) {
            loadOlderMessages();
        }
    }, { passive: true });

    // Botón de opciones del chat: eliminar amigo
    const optionsBtn = document.getElementById('chat-options-btn');
    if (optionsBtn) {
        optionsBtn.addEventListener('click', async () => {
            const { activeChat } = store.getState();
            if (!activeChat) return;
            const friendName = activeChat.friendInfo?.username || 'este usuario';
            if (!confirm(`¿Eliminar a ${friendName} de tus amigos?`)) return;
            try {
                await friendsApi.remove(activeChat.friendId);
                applyFriendRemoved(activeChat.friendId);
                showToast('Amistad eliminada', 'info');
            } catch (err) {
                showToast(err.message || 'No se pudo eliminar amigo', 'error');
            }
        });
    }

    // Observar cambios en activeChat
    store.subscribe('activeChat', (chat) => {
        if (chat) {
            const isSameConversation = activeFriendId === chat.friendId;
            activeFriendId = chat.friendId;
            updateChatHeader(chat.friendInfo);
            if (!isSameConversation) {
                pendingScroll = { mode: 'bottom' };
                renderMessages();
                markAsRead(chat.friendId);
            }
        } else {
            activeFriendId = null;
        }
    });

    // Observar mensajes (cualquier cambio repinta con ajuste de scroll)
    store.subscribe('messages', () => {
        if (activeFriendId) {
            renderMessages();
        }
    });

    // Confirmación de mensaje propio enviado (eco del servidor)
    socket.on('message:sent', ({ message } = {}) => {
        if (!message) return;
        // La conversación se indexa por el amigo (receptor)
        actions.addMessage(message.receiver_id, message);
    });

    // Error al enviar mensaje (servidor, sin ack o eventos externos)
    socket.on('message:error', ({ error, clientMessageId } = {}) => {
        if (clientMessageId) {
            failLocalMessage(clientMessageId);
        }
        showToast(error || 'No se pudo enviar el mensaje', 'error');
    });

    // Al desconectarse el socket, los envíos en curso quedan como error
    socket.on('disconnect', () => {
        markSendingAsFailed();
    });

    // Al (re)conectar, reintentar mensajes pendientes automáticamente
    socket.on('connect', () => {
        retryPendingMessages();
    });
}

function updateChatHeader(friend) {
    if (!friend) return;
    const avatarEl = document.getElementById('chat-avatar');
    const nameEl = document.getElementById('chat-name');
    const statusEl = document.getElementById('chat-status');
    const statusTextEl = document.getElementById('chat-status-text');
    if (!avatarEl || !nameEl || !statusEl || !statusTextEl) return;
    avatarEl.innerHTML = getInitials(friend.username);
    avatarEl.style.background = getAvatarColor(friend.username);
    nameEl.textContent = friend.username;
    statusEl.className = 'chat-header-status ' + (friend.is_online ? 'online' : '');
    statusTextEl.textContent = friend.is_online
        ? 'En línea'
        : `Visto ${formatRelativeTime(friend.last_seen)}`;
}

async function handleSendMessage(e) {
    e.preventDefault();

    const input = document.getElementById('chat-input');
    const content = input.value.trim();
    const friendId = activeFriendId;
    const user = store.getState().user;

    if (!content || !friendId || !user) return;

    if (content.length > MAX_MESSAGE_LENGTH) {
        showToast(`El mensaje es demasiado largo (máximo ${MAX_MESSAGE_LENGTH} caracteres)`, 'error');
        return;
    }

    const clientMessageId = generateId();
    const optimistic = {
        id: `temp-${clientMessageId}`,
        client_message_id: clientMessageId,
        sender_id: user.id,
        receiver_id: friendId,
        content,
        read_at: null,
        delivered_at: null,
        created_at: new Date().toISOString(),
        temp: true,
        status: 'sending'
    };

    pendingScroll = { mode: 'bottom' };
    actions.addOptimisticMessage(friendId, optimistic);

    if (activeFriendId === friendId) {
        input.value = '';
        input.style.height = 'auto';
        updateSendButton();
        stopTyping();
    }

    sendMessageAttempt(friendId, clientMessageId);
}

function findMessage(friendId, clientMessageId) {
    const list = store.getState().messages[friendId] || [];
    return list.find(m => m.client_message_id === clientMessageId || m.id === clientMessageId);
}

async function sendMessageAttempt(friendId, clientMessageId, fromRetry = false) {
    const message = findMessage(friendId, clientMessageId);
    if (!message) return;

    const token = (sendTokens.get(clientMessageId) || 0) + 1;
    sendTokens.set(clientMessageId, token);
    const isCurrentAttempt = () => sendTokens.get(clientMessageId) === token;

    actions.setMessageStatus(friendId, clientMessageId, 'sending');

    try {
        let confirmed;
        if (socket.connected) {
            const res = await socket.sendMessage({
                toUserId: friendId,
                content: message.content,
                clientMessageId
            });
            confirmed = res?.message;
        } else {
            const data = await messagesApi.send({
                receiverId: friendId,
                content: message.content,
                clientMessageId
            });
            confirmed = data?.message;
        }

        if (!isCurrentAttempt()) return;

        if (!confirmed) {
            throw new Error('El servidor no confirmó el mensaje');
        }

        actions.addMessage(friendId, confirmed);

        // Si el texto se había restaurado en el input tras un fallo y el
        // reintento funciona, limpiarlo para evitar un envío duplicado.
        if (fromRetry && activeFriendId === friendId) {
            const input = document.getElementById('chat-input');
            if (input && input.value.trim() === message.content) {
                input.value = '';
                input.style.height = 'auto';
                updateSendButton();
            }
        }
    } catch (err) {
        if (!isCurrentAttempt()) return;
        actions.setMessageStatus(friendId, clientMessageId, 'error');
        restoreTextIfEmpty(friendId, message.content);
        showToast(err.message || 'No se pudo enviar el mensaje', 'error');
    } finally {
        if (isCurrentAttempt()) {
            sendTokens.delete(clientMessageId);
        }
    }
}

function failLocalMessage(clientMessageId) {
    const { messages, user } = store.getState();
    for (const [friendId, list] of Object.entries(messages)) {
        const msg = list.find(m => m.client_message_id === clientMessageId);
        if (!msg) continue;
        // Invalidar intento en curso
        sendTokens.set(clientMessageId, (sendTokens.get(clientMessageId) || 0) + 1);
        actions.setMessageStatus(friendId, clientMessageId, 'error');
        if (msg.sender_id === user?.id) {
            restoreTextIfEmpty(friendId, msg.content);
        }
        break;
    }
}

function restoreTextIfEmpty(friendId, content) {
    if (activeFriendId !== friendId) return;
    const input = document.getElementById('chat-input');
    if (!input || input.value.trim() !== '') return;
    input.value = content;
    autoResizeTextarea(input);
    updateSendButton();
}

function retryMessageFromUi(clientMessageId) {
    if (!activeFriendId || !clientMessageId) return;
    const message = findMessage(activeFriendId, clientMessageId);
    if (!message || !message.temp) return;
    sendMessageAttempt(activeFriendId, clientMessageId, true);
}

function markSendingAsFailed() {
    const { messages, user } = store.getState();
    if (!user) return;
    for (const [friendId, list] of Object.entries(messages)) {
        for (const m of list) {
            if (m.sender_id === user.id && m.temp && m.status === 'sending' && m.client_message_id) {
                sendTokens.set(m.client_message_id, (sendTokens.get(m.client_message_id) || 0) + 1);
                actions.setMessageStatus(friendId, m.client_message_id, 'error');
                restoreTextIfEmpty(friendId, m.content);
            }
        }
    }
}

// Reintenta automáticamente los mensajes fallidos (p. ej. al reconectar)
export function retryPendingMessages() {
    const { messages, user } = store.getState();
    if (!user) return;
    for (const [friendId, list] of Object.entries(messages)) {
        for (const m of list) {
            if (m.sender_id === user.id && m.temp && m.status === 'error' && m.client_message_id) {
                sendMessageAttempt(friendId, m.client_message_id, true);
            }
        }
    }
}

function updateSendButton() {
    const input = document.getElementById('chat-input');
    const sendBtn = document.getElementById('chat-send-btn');
    sendBtn.disabled = !input.value.trim();
}

function handleTyping() {
    if (!activeFriendId) return;

    socket.startTyping(activeFriendId);

    clearTimeout(typingTimeout);
    typingTimeout = setTimeout(() => {
        stopTyping();
    }, 2000);
}

function stopTyping() {
    if (!activeFriendId) return;
    socket.stopTyping(activeFriendId);
    clearTimeout(typingTimeout);
}

// Exportado para que friends.js lo use al abrir conversación o recibir mensajes
export function markAsRead(friendId) {
    if (!friendId) return;
    actions.markMessagesRead(friendId);
    if (socket.connected) {
        socket.markMessagesRead(friendId);
    } else {
        messagesApi.markRead(friendId).catch(() => {});
    }
}

// ============================================
// Carga de historial y paginación
// ============================================

export async function loadMessages(friendId) {
    actions.setLoading('messages', true);
    try {
        const data = await messagesApi.get(friendId, { limit: 50 });
        const current = store.getState().activeChat?.friendId === friendId;
        if (current) {
            pendingScroll = { mode: 'bottom' };
        }
        actions.setMessages(friendId, data.messages || [], {
            hasMore: !!data.hasMore,
            nextCursor: data.nextCursor || null
        });
        actions.markMessagesRead(friendId);
    } catch (err) {
        actions.setMessageMeta(friendId, { loaded: true, loadError: true });
        if (activeFriendId === friendId) renderMessages();
        showToast('Error cargando mensajes: ' + err.message, 'error');
    } finally {
        actions.setLoading('messages', false);
    }
}

export async function loadOlderMessages() {
    const friendId = activeFriendId;
    if (!friendId) return;

    const meta = selectors.getMessageMeta(friendId);
    if (!meta.hasMore || !meta.nextCursor || meta.loadingOlder) return;

    actions.setMessageMeta(friendId, { loadingOlder: true });
    if (activeFriendId === friendId) renderMessages();

    try {
        const data = await messagesApi.get(friendId, { limit: 50, before: meta.nextCursor });

        if (activeFriendId === friendId) {
            const container = document.getElementById('chat-messages');
            pendingScroll = {
                mode: 'preserve',
                prevHeight: container.scrollHeight,
                prevTop: container.scrollTop
            };
            actions.prependMessages(friendId, data.messages || [], {
                hasMore: !!data.hasMore,
                nextCursor: data.nextCursor || null
            });
        } else {
            actions.prependMessages(friendId, data.messages || [], {
                hasMore: !!data.hasMore,
                nextCursor: data.nextCursor || null
            });
        }
    } catch (err) {
        actions.setMessageMeta(friendId, { loadingOlder: false });
        if (activeFriendId === friendId) renderMessages();
        showToast('Error cargando mensajes anteriores: ' + err.message, 'error');
    }
}

// Al volver a la pestaña o reconectar, sincronizar los últimos mensajes sin
// perder las páginas antiguas ya cargadas.
export async function syncActiveConversation() {
    const friendId = activeFriendId;
    if (!friendId) return;
    try {
        const existing = store.getState().messages[friendId] || [];
        const existingIds = new Set(existing.filter(m => !m.temp).map(m => m.id));

        let data = await messagesApi.get(friendId, { limit: 50 });
        let collected = [...(data.messages || [])];
        let earliestMeta = { hasMore: !!data.hasMore, nextCursor: data.nextCursor || null };
        let overlap = collected.some(m => existingIds.has(m.id));
        let guard = 0;

        // Si mientras tanto se perdieron más de 50 mensajes, recorrer páginas
        // hasta conectar con el historial ya cargado (sin dejar huecos).
        while (existingIds.size > 0 && !overlap && earliestMeta.hasMore &&
               earliestMeta.nextCursor && guard < 10) {
            guard++;
            data = await messagesApi.get(friendId, {
                limit: 50,
                before: earliestMeta.nextCursor
            });
            collected = [...(data.messages || []), ...collected];
            earliestMeta = { hasMore: !!data.hasMore, nextCursor: data.nextCursor || null };
            overlap = (data.messages || []).some(m => existingIds.has(m.id));
        }

        if (activeFriendId !== friendId) return;
        pendingScroll = { mode: 'auto' };
        actions.mergeLatestMessages(friendId, collected, earliestMeta);
        actions.markMessagesRead(friendId);
    } catch {
        // Sin conexión: el socket se encargará al reconectar
    }
}

// ============================================
// Renderizado de mensajes
// ============================================

function renderStatus(msg) {
    if (msg.status === 'sending') {
        return '<span class="message-status sending" data-status="sending" title="Enviando" aria-label="Enviando">· · ·</span>';
    }
    if (msg.status === 'error') {
        return `<span class="message-status error" data-status="error" role="status">No enviado` +
            `<button type="button" class="retry-btn" data-action="retry" data-client-id="${escapeHtml(msg.client_message_id || '')}" aria-label="Reintentar envío">Reintentar</button></span>`;
    }
    if (msg.read_at) {
        return '<span class="message-status read" data-status="read" title="Leído" aria-label="Leído">✓✓</span>';
    }
    if (msg.delivered_at) {
        return '<span class="message-status delivered" data-status="delivered" title="Recibido" aria-label="Recibido">✓✓</span>';
    }
    return '<span class="message-status sent" data-status="sent" title="Enviado" aria-label="Enviado">✓</span>';
}

export function renderMessages() {
    const container = document.getElementById('chat-messages');
    if (!container || !activeFriendId) return;

    const friendId = activeFriendId;
    const { messages, user, activeChat } = store.getState();
    const msgs = messages[friendId] || [];
    const meta = selectors.getMessageMeta(friendId);

    const scrollMode = pendingScroll;
    pendingScroll = null;

    const prevScrollTop = container.scrollTop;
    const prevScrollHeight = container.scrollHeight;
    const distanceFromBottom = prevScrollHeight - prevScrollTop - container.clientHeight;
    const wasNearBottom = distanceFromBottom < 120;

    if (msgs.length === 0) {
        if (meta.loaded && meta.loadError) {
            container.innerHTML = `
                <div class="messages-error" role="alert">
                    <p>No se pudo cargar el historial.</p>
                    <button type="button" class="btn btn-secondary btn-sm" data-action="reload-messages">Reintentar</button>
                </div>
            `;
        } else if (meta.loaded) {
            container.innerHTML = `
                <div class="empty-state" style="flex:1; margin-top: var(--space-8)">
                    <div class="empty-state-icon">💬</div>
                    <h4 class="empty-state-title">Sin mensajes aún</h4>
                    <p class="empty-state-text">Envía el primer mensaje</p>
                </div>
            `;
        } else {
            container.innerHTML = '<div class="messages-loading" role="status" aria-label="Cargando mensajes"><div class="spinner"></div></div>';
        }
        return;
    }

    const currentUserId = user?.id;
    const friendName = activeChat?.friendInfo?.username || 'Usuario';

    const parts = [];
    if (meta.hasMore) {
        parts.push(
            `<button type="button" class="btn btn-ghost btn-sm load-older-btn" data-action="load-older"${meta.loadingOlder ? ' disabled' : ''}>` +
            `${meta.loadingOlder ? '<span class="spinner spinner-sm"></span> Cargando…' : 'Cargar mensajes anteriores'}</button>`
        );
    } else {
        parts.push('<div class="history-start">Inicio del historial</div>');
    }

    let prevMsg = null;
    for (const msg of msgs) {
        const isOwn = msg.sender_id === currentUserId;
        const showAvatar = !isOwn && (!prevMsg || prevMsg.sender_id !== msg.sender_id);
        const showTime = !prevMsg ||
            new Date(msg.created_at).getHours() !== new Date(prevMsg.created_at).getHours() ||
            new Date(msg.created_at).getMinutes() !== new Date(prevMsg.created_at).getMinutes();
        const errorClass = msg.status === 'error' ? ' error' : '';

        parts.push(`
            <div class="message ${isOwn ? 'own' : ''}${errorClass}" data-message-id="${escapeHtml(String(msg.id))}" data-client-id="${escapeHtml(msg.client_message_id || '')}">
                ${!isOwn ? (showAvatar
                    ? `<div class="avatar avatar-sm" style="background: ${getAvatarColor(friendName)}">${getInitials(friendName)}</div>`
                    : '<div style="width:40px"></div>') : ''}
                <div class="message-content">
                    <div class="message-bubble">${escapeHtml(msg.content)}</div>
                    <div class="message-time">
                        ${formatTime(msg.created_at)}
                        ${isOwn ? renderStatus(msg) : ''}
                    </div>
                </div>
            </div>
        `);
        void showTime;
        prevMsg = msg;
    }

    container.innerHTML = parts.join('');

    if (scrollMode?.mode === 'preserve') {
        container.scrollTop = scrollMode.prevTop + (container.scrollHeight - scrollMode.prevHeight);
    } else if (scrollMode?.mode === 'bottom') {
        container.scrollTop = container.scrollHeight;
    } else if (scrollMode?.mode === 'auto') {
        // Mantener al usuario al final si ya estaba abajo; si no, conservar posición
        container.scrollTop = wasNearBottom ? container.scrollHeight : prevScrollTop;
    } else {
        container.scrollTop = wasNearBottom ? container.scrollHeight : prevScrollTop;
    }
}

// ============================================
// Typing Indicator
// ============================================

export function updateTypingIndicator() {
    const typingEl = document.getElementById('chat-typing');
    const { typingUsers, activeChat, users } = store.getState();

    if (!typingEl) return;

    if (!activeChat || typingUsers.size === 0) {
        typingEl.textContent = '';
        return;
    }

    const friendId = activeChat.friendId;
    if (typingUsers.has(friendId)) {
        const friend = users.find(u => u.id === friendId) || activeChat.friendInfo;
        typingEl.textContent = `${friend?.username || 'Alguien'} está escribiendo...`;
    } else {
        typingEl.textContent = '';
    }
}
