// ============================================
// Auth Module - Login / Register
// ============================================

import { authApi } from './api.js';
import { store, actions } from './state.js';
import { showToast } from './utils.js';

let currentTab = 'login';

export function initAuth() {
    const loginForm = document.getElementById('login-form');
    const registerForm = document.getElementById('register-form');
    const tabs = document.querySelectorAll('.auth-tab');
    const switchLinks = document.querySelectorAll('[data-switch]');
    const loginLink = document.getElementById('login-link');

    // Cambio de tabs
    tabs.forEach(tab => {
        tab.addEventListener('click', () => switchTab(tab.dataset.tab));
    });

    switchLinks.forEach(link => {
        link.addEventListener('click', (e) => {
            e.preventDefault();
            switchTab(link.dataset.switch);
        });
    });

    // Login form
    loginForm.addEventListener('submit', handleLogin);

    // Register form
    registerForm.addEventListener('submit', handleRegister);

    // Input validation feedback
    ['register-username', 'register-email', 'register-password'].forEach(id => {
        const input = document.getElementById(id);
        input.addEventListener('input', () => clearFieldError(id));
        input.addEventListener('blur', () => validateField(id));
    });
}

function switchTab(tab) {
    currentTab = tab;

    document.querySelectorAll('.auth-tab').forEach(t => {
        t.classList.toggle('active', t.dataset.tab === tab);
        t.setAttribute('aria-selected', t.dataset.tab === tab);
    });

    document.getElementById('login-form').classList.toggle('hidden', tab !== 'login');
    document.getElementById('login-form').hidden = tab !== 'login';

    document.getElementById('register-form').classList.toggle('hidden', tab !== 'register');
    document.getElementById('register-form').hidden = tab !== 'register';

    const loginLink = document.getElementById('login-link');
    if (loginLink) loginLink.hidden = tab !== 'register';

    // Limpiar errores
    clearAllErrors();
}

async function handleLogin(e) {
    e.preventDefault();
    const form = e.target;
    const submitBtn = form.querySelector('button[type="submit"]');
    const btnText = submitBtn.querySelector('.btn-text');
    const btnLoader = submitBtn.querySelector('.btn-loader');

    const email = form.elements.email.value.trim();
    const password = form.elements.password.value;

    if (!email || !password) {
        showToast('Completa todos los campos', 'error');
        return;
    }

    setLoading(submitBtn, btnText, btnLoader, true);

    try {
        const data = await authApi.login({ email, password });
        actions.setUser(data.user);
        showToast('Bienvenido, ' + data.user.username, 'success');

        // Redirigir a chat
        setTimeout(() => window.location.href = '/chat.html', 500);
    } catch (err) {
        showToast(err.message, 'error');
    } finally {
        setLoading(submitBtn, btnText, btnLoader, false);
    }
}

async function handleRegister(e) {
    e.preventDefault();
    const form = e.target;
    const submitBtn = form.querySelector('button[type="submit"]');
    const btnText = submitBtn.querySelector('.btn-text');
    const btnLoader = submitBtn.querySelector('.btn-loader');

    const username = form.elements.username.value.trim();
    const email = form.elements.email.value.trim();
    const password = form.elements.password.value;

    // Validación cliente
    const errors = validateRegisterForm(username, email, password);
    if (Object.keys(errors).length > 0) {
        Object.entries(errors).forEach(([field, message]) => showFieldError(`register-${field}`, message));
        showToast('Corrige los errores', 'error');
        return;
    }

    setLoading(submitBtn, btnText, btnLoader, true);

    try {
        const data = await authApi.register({ username, email, password });
        actions.setUser(data.user);
        showToast('Cuenta creada. Bienvenido, ' + data.user.username, 'success');

        setTimeout(() => window.location.href = '/chat.html', 500);
    } catch (err) {
        if (err.details) {
            err.details.forEach(d => {
                const field = d.split(':')[0].trim().toLowerCase();
                showFieldError(`register-${field}`, d.split(':').slice(1).join(':').trim());
            });
        }
        showToast(err.message, 'error');
    } finally {
        setLoading(submitBtn, btnText, btnLoader, false);
    }
}

function validateRegisterForm(username, email, password) {
    const errors = {};

    if (username.length < 3) errors.username = 'Mínimo 3 caracteres';
    else if (username.length > 50) errors.username = 'Máximo 50 caracteres';
    else if (!/^[a-zA-Z0-9_]+$/.test(username)) errors.username = 'Solo letras, números y guión bajo';

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) errors.email = 'Email inválido';

    if (password.length < 8) errors.password = 'Mínimo 8 caracteres';

    return errors;
}

function validateField(id) {
    const input = document.getElementById(id);
    const value = input.value.trim();

    if (id === 'register-username') {
        if (value && (value.length < 3 || value.length > 50 || !/^[a-zA-Z0-9_]+$/.test(value))) {
            showFieldError(id, 'Usuario inválido (3-50 chars, solo alfanumérico y _)');
        } else {
            clearFieldError(id);
        }
    } else if (id === 'register-email') {
        if (value && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) {
            showFieldError(id, 'Email inválido');
        } else {
            clearFieldError(id);
        }
    } else if (id === 'register-password') {
        if (value && value.length < 8) {
            showFieldError(id, 'Mínimo 8 caracteres');
        } else {
            clearFieldError(id);
        }
    }
}

function showFieldError(fieldId, message) {
    const input = document.getElementById(fieldId);
    const errorEl = document.getElementById(`${fieldId}-error`);
    input.classList.add('input-error');
    if (errorEl) {
        errorEl.textContent = message;
        errorEl.classList.remove('hidden');
    }
}

function clearFieldError(fieldId) {
    const input = document.getElementById(fieldId);
    const errorEl = document.getElementById(`${fieldId}-error`);
    input.classList.remove('input-error');
    if (errorEl) {
        errorEl.classList.add('hidden');
    }
}

function clearAllErrors() {
    ['register-username', 'register-email', 'register-password'].forEach(clearFieldError);
}

function setLoading(btn, textEl, loaderEl, loading) {
    btn.disabled = loading;
    textEl.classList.toggle('hidden', loading);
    loaderEl.classList.toggle('hidden', !loading);
}

export async function logout() {
    try {
        await authApi.logout();
    } catch (err) {
        console.error('Logout error:', err);
    } finally {
        actions.logout();
        window.location.href = '/';
    }
}