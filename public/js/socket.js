// ============================================
// Socket.io Client Wrapper
// ============================================

import { io } from 'socket.io-client';

class SocketClient {
    constructor() {
        this.socket = null;
        this.listeners = new Map();
        this.connected = false;
        this.reconnectAttempts = 0;
        this.maxReconnectAttempts = 10;
    }

    connect(token) {
        if (this.socket?.connected) return Promise.resolve();

        return new Promise((resolve, reject) => {
            this.socket = io(window.location.origin, {
                auth: token ? { token } : {},
                withCredentials: true,
                transports: ['websocket', 'polling'],
                reconnection: true,
                reconnectionAttempts: this.maxReconnectAttempts,
                reconnectionDelay: 1000,
                reconnectionDelayMax: 5000,
                timeout: 20000
            });

            this.socket.on('connect', () => {
                console.log('🔌 Socket conectado:', this.socket.id);
                this.connected = true;
                this.reconnectAttempts = 0;
                this.emit('user:online');
                this.dispatch('connect');
                resolve();
            });

            this.socket.on('disconnect', (reason) => {
                console.log('🔌 Socket desconectado:', reason);
                this.connected = false;
                this.dispatch('disconnect', reason);
                if (reason === 'io server disconnect') {
                    // El servidor nos desconectó, no reconectar automáticamente
                    this.socket.connect();
                }
            });

            this.socket.on('connect_error', (err) => {
                console.error('🔌 Error de conexión:', err.message);
                this.reconnectAttempts++;
                if (this.reconnectAttempts >= this.maxReconnectAttempts) {
                    reject(new Error('No se pudo conectar al servidor'));
                }
            });

            // Reenviar eventos a listeners registrados
            this.socket.onAny((event, ...args) => {
                const callbacks = this.listeners.get(event) || [];
                callbacks.forEach(cb => cb(...args));
            });
        });
    }

    disconnect() {
        if (this.socket) {
            this.socket.emit('user:offline');
            this.socket.disconnect();
            this.socket = null;
            this.connected = false;
        }
    }

    // Eventos
    on(event, callback) {
        if (!this.listeners.has(event)) {
            this.listeners.set(event, []);
        }
        this.listeners.get(event).push(callback);

        // Retornar función para desuscribirse
        return () => {
            const callbacks = this.listeners.get(event) || [];
            const index = callbacks.indexOf(callback);
            if (index > -1) callbacks.splice(index, 1);
        };
    }

    // Emite eventos locales (connect/disconnect) a los listeners registrados
    dispatch(event, data) {
        const callbacks = this.listeners.get(event) || [];
        callbacks.forEach(cb => {
            try {
                cb(data);
            } catch (err) {
                console.error(`Error en listener ${event}:`, err);
            }
        });
    }

    off(event, callback) {
        if (!callback) {
            this.listeners.delete(event);
        } else {
            const callbacks = this.listeners.get(event) || [];
            const index = callbacks.indexOf(callback);
            if (index > -1) callbacks.splice(index, 1);
        }
    }

    emit(event, data) {
        if (this.socket?.connected) {
            this.socket.emit(event, data);
        } else {
            console.warn('Socket no conectado, evento no enviado:', event);
        }
    }

    // Métodos de conveniencia
    // Amistad
    sendFriendRequest(userId) { this.emit('friend:request', { toUserId: userId }); }
    acceptFriendRequest(requestId) { this.emit('friend:accept', { requestId }); }
    rejectFriendRequest(requestId) { this.emit('friend:reject', { requestId }); }
    removeFriend(friendId) { this.emit('friend:remove', { friendId }); }

    // Mensajes: envío con acuse de recibo y timeout de confirmación
    sendMessage(payload) {
        return new Promise((resolve, reject) => {
            if (!this.socket?.connected) {
                return reject(new Error('Sin conexión en tiempo real'));
            }
            const data = typeof payload === 'string'
                ? { toUserId: payload }
                : payload;

            this.socket.timeout(10000).emit('message:send', data, (err, response) => {
                if (err) {
                    return reject(new Error('Tiempo de espera agotado al enviar el mensaje'));
                }
                if (!response?.ok) {
                    return reject(new Error(response?.error || 'No se pudo enviar el mensaje'));
                }
                resolve(response);
            });
        });
    }
    markMessagesRead(fromUserId) { this.emit('message:read', { fromUserId }); }
    startTyping(toUserId) { this.emit('typing:start', { toUserId }); }
    stopTyping(toUserId) { this.emit('typing:stop', { toUserId }); }

    // Estado
    setActive() { this.emit('user:active'); }
}

// Singleton
export const socket = new SocketClient();