// ============================================
// State Management - Reactivo simple
// ============================================

function createStore(initialState = {}) {
    let state = { ...initialState };
    const listeners = new Map();

    function getState() {
        return state;
    }

    function setState(partial) {
        const prevState = state;
        state = { ...state, ...partial };
        notifyListeners(state, prevState);
    }

    function subscribe(key, callback) {
        if (!listeners.has(key)) {
            listeners.set(key, new Set());
        }
        listeners.get(key).add(callback);

        // Llamar inmediatamente con valor actual
        callback(state[key], undefined);

        return () => {
            listeners.get(key)?.delete(callback);
        };
    }

    function notifyListeners(newState, prevState) {
        listeners.forEach((callbacks, key) => {
            if (newState[key] !== prevState[key]) {
                callbacks.forEach(cb => cb(newState[key], prevState[key]));
            }
        });
    }

    return { getState, setState, subscribe };
}

function timeValue(value) {
    if (!value) return 0;
    const time = new Date(value).getTime();
    return Number.isNaN(time) ? 0 : time;
}

function sortChats(chats) {
    return [...chats].sort((a, b) => {
        const diff = timeValue(b.lastMessageAt) - timeValue(a.lastMessageAt);
        if (diff !== 0) return diff;
        return (a.friend?.username || '').localeCompare(b.friend?.username || '');
    });
}

function isNewerOrEqual(messageTime, chatTime) {
    return timeValue(messageTime) >= timeValue(chatTime);
}

function applyPreview(chats, friendId, message) {
    let changed = false;
    const updated = chats.map(chat => {
        if (chat.friend.id !== friendId) return chat;

        const isOptimistic = !!message.temp;
        const matchesPending = chat.lastMessagePending &&
            !!message.client_message_id &&
            chat.lastMessageClientId === message.client_message_id;
        const chatServerTime = chat.lastMessageServerAt ||
            (chat.lastMessagePending ? null : chat.lastMessageAt);

        let allow;
        if (isOptimistic) {
            allow = true;
        } else if (matchesPending) {
            allow = true;
        } else if (chat.lastMessagePending) {
            // Confirmación de un envío propio anterior mientras el último
            // mensaje visible sigue siendo otro envío optimista: no pisarlo.
            const isEarlierOwnEcho = message.client_message_id &&
                message.sender_id === chat.lastMessageSenderId;
            allow = !isEarlierOwnEcho;
        } else {
            allow = !chatServerTime || isNewerOrEqual(message.created_at, chatServerTime);
        }

        if (!allow) return chat;
        changed = true;
        const next = {
            ...chat,
            lastMessage: message.content,
            lastMessageAt: message.created_at,
            lastMessageSenderId: message.sender_id,
            lastMessagePending: isOptimistic,
            lastMessageClientId: isOptimistic ? (message.client_message_id || null) : null
        };
        if (!isOptimistic) {
            next.lastMessageServerAt = message.created_at;
        }
        return next;
    });
    return changed ? sortChats(updated) : chats;
}

// Store principal
export const store = createStore({
    // Auth
    user: null,
    isAuthenticated: false,

    // UI
    activePanel: 'users', // users, requests, chats
    activeChat: null, // { friendId, friendInfo }
    sidebarOpen: false,
    userMenuOpen: false,

    // Data
    users: [],
    requests: [],
    chats: [],
    messages: {}, // friendId -> messages[]
    messageMeta: {}, // friendId -> { hasMore, nextCursor, loadingOlder, loaded }
    unreadCounts: {}, // friendId -> count
    typingUsers: new Set(),

    // Loading states
    loading: {
        users: false,
        requests: false,
        chats: false,
        messages: false,
        sending: false
    },

    // Error
    error: null
});

// Selectores derivados
export const selectors = {
    getActiveChatMessages: () => {
        const { activeChat, messages } = store.getState();
        if (!activeChat) return [];
        return messages[activeChat.friendId] || [];
    },

    getMessageMeta: (friendId) => {
        return store.getState().messageMeta[friendId] || {
            hasMore: false,
            nextCursor: null,
            loadingOlder: false,
            loaded: false
        };
    },

    getFriendOnline: (friendId) => {
        const { users, chats } = store.getState();
        const user = users.find(u => u.id === friendId);
        const chat = chats.find(c => c.friend?.id === friendId);
        return user?.is_online ?? chat?.friend?.is_online ?? false;
    },

    getUnreadCount: (friendId) => {
        return store.getState().unreadCounts[friendId] || 0;
    },

    getTotalUnread: () => {
        return Object.values(store.getState().unreadCounts).reduce((a, b) => a + b, 0);
    },

    isTyping: (friendId) => {
        return store.getState().typingUsers.has(friendId);
    }
};

// Helpers para mutaciones comunes
export const actions = {
    setUser: (user) => store.setState({ user, isAuthenticated: !!user }),

    setActivePanel: (panel) => store.setState({ activePanel: panel }),

    setActiveChat: (chat) => store.setState({ activeChat: chat }),

    setSidebarOpen: (open) => store.setState({ sidebarOpen: open }),

    setUserMenuOpen: (open) => store.setState({ userMenuOpen: open }),

    setUsers: (users) => store.setState({ users }),

    addUser: (user) => {
        const { users } = store.getState();
        if (!users.find(u => u.id === user.id)) {
            store.setState({ users: [...users, user] });
        }
    },

    updateUser: (userId, updates) => {
        const { users } = store.getState();
        store.setState({
            users: users.map(u => u.id === userId ? { ...u, ...updates } : u)
        });
    },

    setRequests: (requests) => store.setState({ requests }),

    addRequest: (request) => {
        const { requests } = store.getState();
        if (!requests.find(r => r.id === request.id)) {
            store.setState({ requests: [request, ...requests] });
        }
    },

    removeRequest: (requestId) => {
        const { requests } = store.getState();
        store.setState({ requests: requests.filter(r => r.id !== requestId) });
    },

    updateRequest: (requestId, updates) => {
        const { requests } = store.getState();
        store.setState({
            requests: requests.map(r => r.id === requestId ? { ...r, ...updates } : r)
        });
    },

    setChats: (chats) => store.setState({ chats: sortChats(chats) }),

    // Construye chats y no leídos desde la vista general del servidor.
    // Conserva vistas previas optimistas pendientes de confirmación.
    setConversations: (conversations) => {
        const { activeChat, chats: previousChats } = store.getState();
        const chats = conversations.map(conv => {
            const previous = previousChats.find(c => c.friend.id === conv.friend.id);
            const serverLastAt = conv.lastMessage?.created_at ?? null;
            const keepPending = !!previous?.lastMessagePending;
            const keepNewerLocal = !keepPending &&
                !!previous?.lastMessageServerAt &&
                timeValue(previous.lastMessageServerAt) > timeValue(serverLastAt);

            const lastMessage = keepPending
                ? previous.lastMessage
                : keepNewerLocal
                    ? previous.lastMessage
                    : (conv.lastMessage?.content ?? null);
            const lastMessageAt = keepPending
                ? previous.lastMessageAt
                : keepNewerLocal
                    ? previous.lastMessageAt
                    : serverLastAt;
            const lastMessageSenderId = keepPending
                ? previous.lastMessageSenderId
                : keepNewerLocal
                    ? previous.lastMessageSenderId
                    : (conv.lastMessage?.sender_id ?? null);
            const lastMessageServerAt = keepPending
                ? previous.lastMessageServerAt
                : keepNewerLocal
                    ? previous.lastMessageServerAt
                    : serverLastAt;

            return {
                friend: conv.friend,
                lastMessage,
                lastMessageAt,
                lastMessageServerAt,
                lastMessageSenderId,
                lastMessagePending: keepPending,
                lastMessageClientId: keepPending ? previous.lastMessageClientId : null,
                hasUnread: conv.unreadCount > 0
            };
        });
        const unreadCounts = {};
        for (const conv of conversations) {
            unreadCounts[conv.friend.id] = conv.unreadCount || 0;
        }

        // Mantener actualizado el amigo del chat activo (presencia, nombre...)
        let nextActiveChat = activeChat;
        if (activeChat) {
            const fresh = conversations.find(c => c.friend.id === activeChat.friendId);
            if (fresh) {
                nextActiveChat = { friendId: activeChat.friendId, friendInfo: fresh.friend };
            }
        }

        store.setState({
            chats: sortChats(chats),
            unreadCounts,
            activeChat: nextActiveChat
        });
    },

    addChat: (chat) => {
        const { chats } = store.getState();
        if (!chats.find(c => c.friend.id === chat.friend.id)) {
            store.setState({ chats: sortChats([chat, ...chats]) });
        }
    },

    updateChat: (friendId, updates) => {
        const { chats } = store.getState();
        store.setState({
            chats: sortChats(chats.map(c => c.friend.id === friendId ? { ...c, ...updates } : c))
        });
    },

    removeChat: (friendId) => {
        const { chats, activeChat, messages, messageMeta, unreadCounts } = store.getState();
        const nextMessages = { ...messages };
        delete nextMessages[friendId];
        const nextMeta = { ...messageMeta };
        delete nextMeta[friendId];
        const nextUnread = { ...unreadCounts };
        delete nextUnread[friendId];
        store.setState({
            chats: chats.filter(c => c.friend.id !== friendId),
            messages: nextMessages,
            messageMeta: nextMeta,
            unreadCounts: nextUnread,
            activeChat: activeChat?.friendId === friendId ? null : activeChat
        });
    },

    setMessages: (friendId, list, meta = {}) => {
        const { messages, messageMeta } = store.getState();
        store.setState({
            messages: { ...messages, [friendId]: list },
            messageMeta: {
                ...messageMeta,
                [friendId]: {
                    hasMore: !!meta.hasMore,
                    nextCursor: meta.nextCursor || null,
                    loadingOlder: false,
                    loaded: true
                }
            }
        });
    },

    setMessageMeta: (friendId, meta) => {
        const { messageMeta } = store.getState();
        store.setState({
            messageMeta: {
                ...messageMeta,
                [friendId]: { ...(messageMeta[friendId] || {}), ...meta }
            }
        });
    },

    prependMessages: (friendId, olderMessages, meta = {}) => {
        const { messages, messageMeta } = store.getState();
        const existing = messages[friendId] || [];
        const seenIds = new Set(existing.map(m => m.id));
        const seenClientIds = new Set(existing.map(m => m.client_message_id).filter(Boolean));
        const unique = olderMessages.filter(m =>
            !seenIds.has(m.id) &&
            !(m.client_message_id && seenClientIds.has(m.client_message_id))
        );
        store.setState({
            messages: { ...messages, [friendId]: [...unique, ...existing] },
            messageMeta: {
                ...messageMeta,
                [friendId]: {
                    ...(messageMeta[friendId] || {}),
                    ...meta,
                    loadingOlder: false
                }
            }
        });
    },

    // Fusiona los últimos mensajes del servidor conservando páginas antiguas
    // ya cargadas y mensajes locales pendientes de confirmación.
    mergeLatestMessages: (friendId, latest, meta = {}) => {
        const { messages, messageMeta } = store.getState();
        const existing = messages[friendId] || [];
        const existingMeta = messageMeta[friendId];

        const latestIds = new Set(latest.map(m => m.id));
        const latestClientIds = new Set(latest.map(m => m.client_message_id).filter(Boolean));

        const pending = existing.filter(m =>
            m.temp && !(m.client_message_id && latestClientIds.has(m.client_message_id))
        );
        const older = existing.filter(m =>
            !m.temp &&
            !latestIds.has(m.id) &&
            !(m.client_message_id && latestClientIds.has(m.client_message_id))
        );

        const combined = [...older, ...latest, ...pending].sort((a, b) => {
            const diff = timeValue(a.created_at) - timeValue(b.created_at);
            if (diff !== 0) return diff;
            return String(a.id).localeCompare(String(b.id));
        });

        let nextMeta;
        if (!existingMeta?.loaded) {
            nextMeta = {
                hasMore: !!meta.hasMore,
                nextCursor: meta.nextCursor || null,
                loadingOlder: false,
                loaded: true
            };
        } else {
            nextMeta = { ...existingMeta, loadingOlder: false };
        }

        store.setState({
            messages: { ...messages, [friendId]: combined },
            messageMeta: { ...messageMeta, [friendId]: nextMeta }
        });
    },

    addOptimisticMessage: (friendId, message) => {
        const { messages, chats, user } = store.getState();
        const existing = messages[friendId] || [];
        const nextChats = applyPreview(chats, friendId, message);
        store.setState({
            messages: { ...messages, [friendId]: [...existing, message] },
            chats: nextChats
        });
        void user;
    },

    setMessageStatus: (friendId, clientMessageId, status) => {
        const { messages } = store.getState();
        const existing = messages[friendId] || [];
        let changed = false;
        const updated = existing.map(m => {
            if (m.client_message_id === clientMessageId || m.id === clientMessageId) {
                if (m.status === status) return m;
                changed = true;
                return { ...m, status };
            }
            return m;
        });
        if (changed) {
            store.setState({ messages: { ...messages, [friendId]: updated } });
        }
    },

    addMessage: (friendId, message) => {
        const state = store.getState();
        const { messages, activeChat, user, chats, unreadCounts } = state;
        const existing = messages[friendId] || [];
        const isOwn = message.sender_id === user?.id;

        const index = existing.findIndex(m =>
            m.id === message.id ||
            (message.client_message_id && m.client_message_id === message.client_message_id)
        );

        let nextMessages;
        let wasNew = false;

        if (index === -1) {
            wasNew = true;
            nextMessages = [...existing, message];
        } else {
            nextMessages = existing.map((m, i) => {
                if (i !== index) return m;
                const merged = {
                    ...m,
                    ...message,
                    client_message_id: message.client_message_id || m.client_message_id
                };
                if (!m.temp) {
                    // Mensaje ya confirmado: mantener status local si lo tuviera
                    if (message.status) merged.status = message.status;
                    else delete merged.status;
                } else {
                    // Reemplazo de un mensaje optimista por la versión del servidor
                    delete merged.status;
                }
                merged.temp = false;
                return merged;
            });
        }

        const active = activeChat?.friendId === friendId;
        let nextUnread = unreadCounts;

        if (!isOwn && wasNew && !message.read_at && !active) {
            nextUnread = {
                ...unreadCounts,
                [friendId]: (unreadCounts[friendId] || 0) + 1
            };
        }

        const nextChats = applyPreview(chats, friendId, message).map(chat => {
            if (chat.friend.id !== friendId) return chat;
            return { ...chat, hasUnread: (nextUnread[friendId] || 0) > 0 };
        });

        store.setState({
            messages: { ...messages, [friendId]: nextMessages },
            unreadCounts: nextUnread,
            chats: nextChats
        });
    },

    // El lector abrió la conversación: marcar mensajes entrantes como leídos
    markMessagesRead: (friendId) => {
        const state = store.getState();
        const { messages, unreadCounts, user, chats } = state;
        const msgs = messages[friendId];
        const currentUnread = unreadCounts[friendId] || 0;
        let changed = false;

        const updated = (msgs || []).map(m => {
            if (!m.read_at && m.sender_id !== user?.id) {
                changed = true;
                return { ...m, read_at: m.read_at || new Date().toISOString() };
            }
            return m;
        });

        if (!changed && currentUnread === 0) return;

        const nextChats = chats.map(chat =>
            chat.friend.id === friendId ? { ...chat, hasUnread: false } : chat
        );

        const nextState = {
            unreadCounts: { ...unreadCounts, [friendId]: 0 },
            chats: nextChats
        };
        if (changed) {
            nextState.messages = { ...messages, [friendId]: updated };
        }
        store.setState(nextState);
    },

    // El amigo leyó mis mensajes: actualizar read_at de los míos sin tocar
    // mis contadores de no leídos.
    markOwnMessagesRead: (friendId, readAt) => {
        const { messages, user } = store.getState();
        const msgs = messages[friendId];
        if (!msgs) return;
        const at = readAt || new Date().toISOString();
        let changed = false;
        const updated = msgs.map(m => {
            if (m.sender_id === user?.id && !m.read_at) {
                changed = true;
                return {
                    ...m,
                    read_at: at,
                    delivered_at: m.delivered_at || at
                };
            }
            return m;
        });
        if (changed) {
            store.setState({ messages: { ...messages, [friendId]: updated } });
        }
    },

    markOwnMessagesDelivered: (friendId, deliveredAt, messageIds = null) => {
        const { messages, user } = store.getState();
        const msgs = messages[friendId];
        if (!msgs) return;
        const at = deliveredAt || new Date().toISOString();
        const idSet = Array.isArray(messageIds) && messageIds.length > 0
            ? new Set(messageIds)
            : null;
        let changed = false;
        const updated = msgs.map(m => {
            if (m.sender_id !== user?.id || m.delivered_at) return m;
            if (idSet && !idSet.has(m.id)) return m;
            changed = true;
            return { ...m, delivered_at: at };
        });
        if (changed) {
            store.setState({ messages: { ...messages, [friendId]: updated } });
        }
    },

    incrementUnread: (friendId) => {
        const { unreadCounts, chats } = store.getState();
        const nextCount = (unreadCounts[friendId] || 0) + 1;
        store.setState({
            unreadCounts: { ...unreadCounts, [friendId]: nextCount },
            chats: chats.map(chat =>
                chat.friend.id === friendId ? { ...chat, hasUnread: true } : chat
            )
        });
    },

    setUnreadCount: (friendId, count) => {
        const { unreadCounts, chats } = store.getState();
        if ((unreadCounts[friendId] || 0) === count) return;
        store.setState({
            unreadCounts: { ...unreadCounts, [friendId]: count },
            chats: chats.map(chat =>
                chat.friend.id === friendId ? { ...chat, hasUnread: count > 0 } : chat
            )
        });
    },

    setLoading: (key, loading) => {
        const { loading: current } = store.getState();
        store.setState({ loading: { ...current, [key]: loading } });
    },

    setError: (error) => store.setState({ error }),

    clearError: () => store.setState({ error: null }),

    addTyping: (friendId) => {
        const { typingUsers } = store.getState();
        const next = new Set(typingUsers);
        next.add(friendId);
        store.setState({ typingUsers: next });
    },

    removeTyping: (friendId) => {
        const { typingUsers } = store.getState();
        const next = new Set(typingUsers);
        next.delete(friendId);
        store.setState({ typingUsers: next });
    },

    // Logout completo
    logout: () => store.setState({
        user: null,
        isAuthenticated: false,
        activeChat: null,
        users: [],
        requests: [],
        chats: [],
        messages: {},
        messageMeta: {},
        unreadCounts: {},
        typingUsers: new Set(),
        error: null
    })
};
