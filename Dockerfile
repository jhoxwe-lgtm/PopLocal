FROM node:20-alpine

WORKDIR /app

# Instalar dependencias del sistema para pg
RUN apk add --no-cache postgresql-client

# Copiar manifests e instalar dependencias reproducibles
COPY package*.json ./
RUN npm ci --omit=dev

# Copiar código fuente
COPY . .

# Exponer puerto
EXPOSE 3000

# Usuario no root para seguridad
USER node

# Comando de inicio
CMD ["node", "server.js"]
