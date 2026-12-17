// ============================================
// API Client - Wrapper para fetch con interceptores
// ============================================

const API_BASE = '/api';

class ApiError extends Error {
    constructor(message, status, code, details) {
        super(message);
        this.name = 'ApiError';
        this.status = status;
        this.code = code;
        this.details = details;
    }
}

async function request(endpoint, options = {}) {
    const url = `${API_BASE}${endpoint}`;

    const config = {
        headers: {
            'Content-Type': 'application/json',
            ...options.headers
        },
        credentials: 'include', // Importante para cookies HttpOnly
        ...options
    };

    if (options.body && typeof options.body === 'object') {
        config.body = JSON.stringify(options.body);
    }

    try {
        const response = await fetch(url, config);

        // Manejar respuestas sin contenido (204)
        if (response.status === 204) {
            return null;
        }

        const data = await response.json().catch(() => ({}));

        if (!response.ok) {
            throw new ApiError(
                data.error || 'Error en la petición',
                response.status,
                data.code,
                data.details
            );
        }

        return data;
    } catch (err) {
        if (err instanceof ApiError) throw err;
        // Error de red
        throw new ApiError('Error de conexión. Verifica que el servidor esté corriendo.', 0, 'NETWORK_ERROR');
    }
}

// Métodos HTTP
export const api = {
    get: (endpoint, params) => {
        const url = params ? `${endpoint}?${new URLSearchParams(params).toString()}` : endpoint;
        return request(url, { method: 'GET' });
    },
    post: (endpoint, body) => request(endpoint, { method: 'POST', body }),
    put: (endpoint, body) => request(endpoint, { method: 'PUT', body }),
    patch: (endpoint, body) => request(endpoint, { method: 'PATCH', body }),
    delete: (endpoint) => request(endpoint, { method: 'DELETE' })
};

// ============================================
// Endpoints específicos
// ============================================

export const authApi = {
    register: (data) => api.post('/auth/register', data),
    login: (data) => api.post('/auth/login', data),
    logout: () => api.post('/auth/logout'),
    me: () => api.get('/auth/me')
};

export const usersApi = {
    list: (params) => api.get('/users', params),
    search: (params) => api.get('/users/search', params),
    get: (id) => api.get(`/users/${id}`),
    updateMe: (data) => api.put('/users/me', data)
};

export const friendsApi = {
    list: () => api.get('/friends'),
    sendRequest: (userId) => api.post(`/friends/request/${userId}`),
    getRequests: () => api.get('/friends/requests'),
    acceptRequest: (id) => api.put(`/friends/request/${id}/accept`),
    rejectRequest: (id) => api.put(`/friends/request/${id}/reject`),
    remove: (friendId) => api.delete(`/friends/${friendId}`)
};

export const messagesApi = {
    conversations: () => api.get('/messages/conversations'),
    get: (friendId, params) => api.get(`/messages/${friendId}`, params),
    send: (data) => api.post('/messages', data),
    markRead: (friendId) => api.put(`/messages/read/${friendId}`),
    unreadCount: () => api.get('/messages/unread/count')
};

export { ApiError };