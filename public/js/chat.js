// ============================================
// Chat Module - Mensajes, Input, Typing
// ============================================

import { socket } from './socket.js';
import { store, actions, selectors } from './state.js';
import { formatTime, formatRelativeTime, escapeHtml, getInitials, getAvatarColor, autoResizeTextarea, showToast } from './utils.js';
import { messagesApi, friendsApi } from './api.js';
import { applyFriendRemoved } from './friends.js';

let typingTimeout = null;
let activeFriendId = null;

export function initChat() {
    // Input form
    const form = document.getElementById('chat-input-form');
    const input = document.getElementById('chat-input');
    const sendBtn = document.getElementById('chat-send-btn');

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
            activeFriendId = chat.friendId;
            updateChatHeader(chat.friendInfo);
            renderMessages();
            scrollToBottom();
            markAsRead(chat.friendId);
        } else {
            activeFriendId = null;
        }
    });

    // Observar mensajes
    store.subscribe('messages', () => {
        if (activeFriendId) {
            renderMessages();
        }
    });

    // Confirmación de mensaje propio enviado (eco del servidor)
    socket.on('message:sent', ({ message }) => {
        // La conversación se indexa por el amigo (receptor)
        actions.addMessage(message.receiver_id, message);
        if (activeFriendId === message.receiver_id) {
            renderMessages();
        }
    });

    // Error al enviar mensaje
    socket.on('message:error', ({ error }) => {
        showToast(error || 'No se pudo enviar el mensaje', 'error');
    });
}

function updateChatHeader(friend) {
    document.getElementById('chat-avatar').innerHTML = getInitials(friend.username);
    document.getElementById('chat-avatar').style.background = getAvatarColor(friend.username);
    document.getElementById('chat-name').textContent = friend.username;
    document.getElementById('chat-status').className = 'chat-header-status ' + (friend.is_online ? 'online' : '');
    document.getElementById('chat-status-text').textContent = friend.is_online ? 'En línea' : `Visto ${formatRelativeTime(friend.last_seen)}`;
}

async function handleSendMessage(e) {
    e.preventDefault();

    const input = document.getElementById('chat-input');
    const content = input.value.trim();
    const friendId = activeFriendId;

    if (!content || !friendId) return;

    if (socket.connected) {
        // Enviar via socket (eco confirmado con message:sent)
        socket.sendMessage(friendId, content);
    } else {
        // Fallback REST si el socket no está conectado
        try {
            const data = await messagesApi.send({ receiverId: friendId, content });
            if (data?.message) actions.addMessage(friendId, data.message);
        } catch (err) {
            showToast(err.message || 'No se pudo enviar el mensaje', 'error');
        }
    }

    if (activeFriendId === friendId) {
        input.value = '';
        input.style.height = 'auto';
        updateSendButton();
        stopTyping();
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

async function markAsRead(friendId) {
    const unread = selectors.getUnreadCount(friendId);
    if (unread > 0) {
        socket.markMessagesRead(friendId);
        // La confirmación via socket actualizará el store
    }
}

// ============================================
// Renderizado de mensajes
// ============================================

export function renderMessages() {
    const container = document.getElementById('chat-messages');
    const { messages, user } = store.getState();
    const msgs = messages[activeFriendId] || [];

    if (msgs.length === 0) {
        container.innerHTML = `
            <div class="empty-state" style="flex:1; margin-top: var(--space-8)">
                <div class="empty-state-icon">💬</div>
                <h4 class="empty-state-title">Sin mensajes aún</h4>
                <p class="empty-state-text">Envía el primer mensaje</p>
            </div>
        `;
        return;
    }

    const currentUserId = user?.id;

    container.innerHTML = msgs.map(msg => {
        const isOwn = msg.sender_id === currentUserId;
        const showAvatar = isOwn ? false : shouldShowAvatar(msg, msgs);
        const showTime = shouldShowTime(msg, msgs);

        return `
            <div class="message ${isOwn ? 'own' : ''}" data-message-id="${msg.id}">
                ${!isOwn && showAvatar ? `<div class="avatar avatar-sm" style="background: ${getAvatarColor(getSenderName(msg))}">${getInitials(getSenderName(msg))}</div>` : '<div style="width:40px"></div>'}
                <div class="message-content">
                    <div class="message-bubble">${escapeHtml(msg.content)}</div>
                    <div class="message-time ${isOwn ? '' : ''}">
                        ${formatTime(msg.created_at)}
                        ${isOwn ? `<span class="message-status ${msg.read_at ? 'read' : ''}">${msg.read_at ? '✓✓' : '✓'}</span>` : ''}
                    </div>
                </div>
            </div>
        `;
    }).join('');

    scrollToBottom();
}

function shouldShowAvatar(msg, allMessages) {
    const index = allMessages.findIndex(m => m.id === msg.id);
    if (index === 0) return true;
    const prev = allMessages[index - 1];
    return prev.sender_id !== msg.sender_id;
}

function shouldShowTime(msg, allMessages) {
    const index = allMessages.findIndex(m => m.id === msg.id);
    if (index === 0) return true;
    const prev = allMessages[index - 1];
    const currTime = new Date(msg.created_at);
    const prevTime = new Date(prev.created_at);
    return currTime.getHours() !== prevTime.getHours() || currTime.getMinutes() !== prevTime.getMinutes();
}

function getSenderName(msg) {
    const { user, activeChat } = store.getState();
    if (msg.sender_id === user?.id) return 'Yo';
    return activeChat?.friendInfo?.username || 'Usuario';
}

function scrollToBottom() {
    const container = document.getElementById('chat-messages');
    container.scrollTop = container.scrollHeight;
}

// ============================================
// Typing Indicator
// ============================================

export function updateTypingIndicator() {
    const typingEl = document.getElementById('chat-typing');
    const { typingUsers, activeChat, users } = store.getState();

    if (!activeChat || typingUsers.size === 0) {
        typingEl.textContent = '';
        return;
    }

    const friendId = activeChat.friendId;
    if (typingUsers.has(friendId)) {
        const friend = users.find(u => u.id === friendId);
        typingEl.textContent = `${friend?.username || 'Alguien'} está escribiendo...`;
    } else {
        typingEl.textContent = '';
    }
}