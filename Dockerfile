# ============================================
# Multi-stage Dockerfile para !PopLocal
# Build stage -> Runtime stage (distroless-like)
# ============================================

# ============================================
# STAGE 1: BUILDER
# ============================================
FROM node:20-alpine AS builder

WORKDIR /app

# Instalar dependencias del sistema para build (pg, bcrypt, etc.)
RUN apk add --no-cache \
    python3 \
    make \
    g++ \
    postgresql-client

# Copiar manifests e instalar TODAS las dependencias (incluyendo dev para tests)
COPY package*.json ./
RUN npm ci

# Copiar código fuente
COPY . .

# Ejecutar SOLO unit tests en build (integration/security requieren BD y env vars)
RUN npm run test:unit

# IMPORTANTE: Podar dev dependencies antes de copiar a runtime
RUN npm prune --omit=dev

# ============================================
# STAGE 2: RUNTIME (minimal)
# ============================================
FROM node:20-alpine AS runtime

WORKDIR /app

# Solo dependencias de runtime del sistema
RUN apk add --no-cache \
    postgresql-client \
    dumb-init

# El usuario node ya existe en node:20-alpine (uid 1000)
# Solo necesitamos asegurar permisos correctos

# Copiar SOLO lo necesario desde builder (ya sin dev deps)
COPY --from=builder --chown=nodejs:nodejs /app/package*.json ./
COPY --from=builder --chown=nodejs:nodejs /app/node_modules ./node_modules
COPY --from=builder --chown=nodejs:nodejs /app/src ./src
COPY --from=builder --chown=nodejs:nodejs /app/public ./public
COPY --from=builder --chown=nodejs:nodejs /app/database ./database
COPY --from=builder --chown=nodejs:nodejs /app/server.js ./
COPY --from=builder --chown=nodejs:nodejs /app/migration-config.js ./
COPY --from=builder --chown=nodejs:nodejs /app/migrations ./migrations
COPY --from=builder --chown=nodejs:nodejs /app/tests ./tests
COPY --from=builder --chown=nodejs:nodejs /app/vitest.config.ts ./

# Variables de entorno por defecto
ENV NODE_ENV=production \
    PORT=3000 \
    NODE_OPTIONS="--max-old-space-size=512"

# Puerto
EXPOSE 3000

# Usuario no-root (node ya existe en node:20-alpine)
USER node

# Healthcheck
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD wget -q -O /dev/null http://127.0.0.1:3000/health || exit 1

# Entrypoint con dumb-init para manejo correcto de señales
ENTRYPOINT ["dumb-init", "--"]

# Comando de inicio
CMD ["node", "server.js"]