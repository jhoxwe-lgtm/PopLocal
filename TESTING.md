# Guía de Pruebas — PopLocal

## Comandos principales

```bash
# Instalar dependencias (incluye devDependencies)
npm ci

# Ejecutar TODOS los tests (unit + integration + security)
npm test

# Ejecutar solo tests unitarios (rápidos, sin BD)
npm run test:unit

# Ejecutar tests de integración (requiere BD)
npm run test:integration

# Ejecutar tests de seguridad
npm run test:security

# Modo watch (re-ejecuta al cambiar archivos)
npm run test:watch

# Con coverage
npm run test:coverage
```

---

## Entorno de pruebas

### Local (sin Docker)
```bash
# 1. Levantar PostgreSQL de test
docker compose -f docker-compose.test.yml up -d postgres-test

# 2. Esperar a que esté listo
docker compose -f docker-compose.test.yml exec postgres-test pg_isready -U chat_test -d localchat_test

# 3. Ejecutar tests
npm run test:integration
# o
npm run test:security

# 4. Limpiar
docker compose -f docker-compose.test.yml down -v
```

### En CI (GitHub Actions)
El workflow `.github/workflows/ci.yml` hace todo automáticamente:
1. `npm ci`
2. Lint / syntax check
3. Unit tests (sin BD)
4. Integration tests (con PostgreSQL efímero en tmpfs)
5. Security tests
6. `npm audit`
7. Docker build + compose validation

---

## Estructura de tests

```
tests/
├── unit/                    # Tests unitarios rápidos (sin BD)
│   ├── validation.test.js   # Schemas Zod
│   └── state.test.js        # Lógica de estado frontend
├── integration/             # Tests de integración (con BD real)
│   ├── auth-flow.test.js    # Registro, login, amistad, mensajería REST
│   └── socket-realtime.test.js  # WebSocket, presencia, typing, read receipts
└── security/                # Tests de ataques
    └── security-attacks.test.js  # SQLi, JWT, CSRF, rate-limit, etc.
```

---

## Variables de entorno para tests

| Variable | Valor por defecto | Descripción |
|----------|-------------------|-------------|
| `BASE_URL` | `http://localhost:3001` | URL base de la app de test |
| `DATABASE_URL` | `postgresql://chat_test:chat_test_password@localhost:5432/localchat_test` | Conexión a PG de test |
| `JWT_SECRET` | `test-secret-key-for-testing-only` | Secreto para firmar JWT |
| `NODE_ENV` | `test` | Entorno de test |

En CI se inyectan automáticamente. En local, crea un `.env.test` si necesitas overrides.

---

## Docker Compose de test

`docker-compose.test.yml` levanta:
- **postgres-test**: PostgreSQL 15 Alpine en `tmpfs` (datos en memoria, se borran al parar)
- **app-test**: Imagen de la app con `NODE_ENV=test`, expone puerto 3001

```bash
# Levantar todo el stack
docker compose -f docker-compose.test.yml up -d --build

# Ver logs
docker compose -f docker-compose.test.yml logs -f

# Parar y limpiar volúmenes
docker compose -f docker-compose.test.yml down -v
```

---

## Cobertura de código

```bash
npm run test:coverage
# Genera reporte en ./coverage/index.html
```

Umbrales recomendados (configurables en `vitest.config.ts`):
- Statements: 80%
- Branches: 70%
- Functions: 80%
- Lines: 80%

---

## Añadir nuevos tests

### Test unitario
1. Crear archivo en `tests/unit/*.test.js`
2. Usar `describe`, `it`, `expect` de Vitest
3. No requerir BD ni red

### Test de integración
1. Crear archivo en `tests/integration/*.test.js`
2. Usar `BASE_URL` y `DATABASE_URL` del entorno
3. Limpiar datos en `afterAll` si es necesario

### Test de seguridad
1. Crear archivo en `tests/security/*.test.js`
2. Seguir patrón de ataques conocidos (SQLi, JWT, CSRF, etc.)

---

## Debugging

```bash
# Ver logs detallados de vitest
npm test -- --reporter=verbose

# Ejecutar un solo archivo
npx vitest run tests/unit/validation.test.js

# Ejecutar tests que coincidan con patrón
npx vitest run -t "Registro"

# Inspeccionar BD de test
docker compose -f docker-compose.test.yml exec postgres-test psql -U chat_test -d localchat_test
```

---

## Troubleshooting

| Problema | Solución |
|----------|----------|
| `ECONNREFUSED` a PostgreSQL | `docker compose -f docker-compose.test.yml up -d postgres-test` y esperar healthcheck |
| Tests fallan por puerto ocupado | Cambiar `BASE_URL` o matar proceso en puerto 3001 |
| `node:internal/modules/cjs/loader` error | Asegurar que `type: "module"` en `package.json` y extensiones `.js` son ESM |
| Coverage no genera reporte | `npm run test:coverage` y abrir `coverage/index.html` |
| Socket.io no conecta en tests | Verificar que `BASE_URL` apunta a la app de test (puerto 3001) |

---

## CI/CD

El workflow `.github/workflows/ci.yml` se ejecuta en:
- Push a `main`
- Pull requests a `main`

Jobs:
1. **lint-and-typecheck** → `node --check` en todos los `.js`
2. **unit-tests** → Sin BD, rápido
3. **integration-tests** → Con PostgreSQL efímero
4. **security-tests** → Ataques simulados
5. **npm-audit** → `--audit-level=high`
6. **docker-build** → Build + `compose config --quiet`
7. **summary** → Falla si alguno falló

Ningún merge a `main` debe pasar con CI en rojo.