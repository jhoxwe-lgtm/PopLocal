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

    setChats: (chats) => store.setState({ chats }),

    addChat: (chat) => {
        const { chats } = store.getState();
        if (!chats.find(c => c.friend.id === chat.friend.id)) {
            store.setState({ chats: [chat, ...chats] });
        }
    },

    updateChat: (friendId, updates) => {
        const { chats } = store.getState();
        store.setState({
            chats: chats.map(c => c.friend.id === friendId ? { ...c, ...updates } : c)
        });
    },

    removeChat: (friendId) => {
        const { chats, activeChat } = store.getState();
        store.setState({
            chats: chats.filter(c => c.friend.id !== friendId),
            activeChat: activeChat?.friendId === friendId ? null : activeChat
        });
    },

    setMessages: (friendId, messages) => {
        const { messages: allMessages } = store.getState();
        store.setState({ messages: { ...allMessages, [friendId]: messages } });
    },

    prependMessages: (friendId, newMessages) => {
        const { messages } = store.getState();
        const existing = messages[friendId] || [];
        // Evitar duplicados por ID
        const ids = new Set(existing.map(m => m.id));
        const unique = newMessages.filter(m => !ids.has(m.id));
        store.setState({ messages: { ...messages, [friendId]: [...unique, ...existing] } });
    },

    addMessage: (friendId, message) => {
        const { messages, activeChat } = store.getState();
        const existing = messages[friendId] || [];
        if (existing.some(m => m.id === message.id)) return;

        store.setState({
            messages: { ...messages, [friendId]: [...existing, message] }
        });

        // Actualizar preview del chat
        if (activeChat?.friendId === friendId) {
            actions.updateChat(friendId, {
                lastMessage: message.content,
                lastMessageAt: message.created_at,
                hasUnread: false
            });
        } else {
            // Incrementar no leídos
            actions.incrementUnread(friendId);
        }
    },

    markMessagesRead: (friendId) => {
        const { messages, unreadCounts } = store.getState();
        const msgs = messages[friendId] || [];
        const updated = msgs.map(m => m.read_at ? m : { ...m, read_at: new Date().toISOString() });
        store.setState({
            messages: { ...messages, [friendId]: updated },
            unreadCounts: { ...unreadCounts, [friendId]: 0 }
        });
    },

    incrementUnread: (friendId) => {
        const { unreadCounts } = store.getState();
        store.setState({
            unreadCounts: { ...unreadCounts, [friendId]: (unreadCounts[friendId] || 0) + 1 }
        });
    },

    setUnreadCount: (friendId, count) => {
        const { unreadCounts } = store.getState();
        store.setState({ unreadCounts: { ...unreadCounts, [friendId]: count } });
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
        unreadCounts: {},
        typingUsers: new Set(),
        error: null
    })
};