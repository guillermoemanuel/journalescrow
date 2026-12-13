# Journal Escrows

Una aplicación dApp no custodial de intercambio condicional de valor en Cardano Preprod, construida con Aiken + MeshJS.

## Visión general

Journal Escrows permite transferencias de valor condicionales con tres ramas terminales:

- **Release**: El iniciador autoriza el pago al beneficiario (la comisión va al tesoro del protocolo).
- **Refund**: Cuando expira el tiempo bloqueado, el valor completo vuelve al iniciador.
- **Cancel**: Ambas partes firman para desenredar el escrow.

## Arquitectura

```
journalescrow/
├── Justfile                   # Task orchestration
├── AGENTS.md                  # Guía para agentes de IA
├── on-chain/                  # Validadores Aiken
├── off-chain/                 # Builders de transacciones MeshJS
├── devnet/                    # Yaci DevKit (devnet local)
├── blueprint/                 # Blueprint CIP-57 Plutus
├── spec/                      # Specificación del protocolo (EARS)
├── docs/                      # Documentación de diseño
└── README.md
```

## Inicio rápido

Requisitos previos: [just](https://github.com/casey/just), Aiken v1.1.24, Node 22.

```bash
# 1. Configurar (ambos archivos están en .gitignore; nunca cometas claves reales)
cp .env.example .env                              # agregar BLOCKFROST_API_KEY (o DEMETER_API_KEY) para preprod
cp off-chain/.env.example off-chain/.env.local    # MNEMONIC y FEE_SINK_ADDRESS del wallet de prueba

# 2. Construir y probar
just build    # Construye todos los componentes (on-chain primero)
just test     # Pruebas Aiken, pruebas off-chain y la prueba end-to-end devnet
just clean    # Elimina los artefactos de construcción

# 3. Ejecutar la app contra preprod (un solo comando)
just frontend # Backend (Fastify) en :3001 + frontend (Vite) en :5173
```

Abre <http://localhost:5173> y conecta una wallet CIP-30 en Preprod. El frontend conversa con el backend a través del proxy `/api`, y el backend usa la clave de provider del `.env`, por lo que **nunca se envía una key al browser**.

## Uso por línea de comandos

```bash
cd off-chain

# Crear un escrow
npx tsx src/cli.ts create <tokenName> <lovelace> <beneficiary> <deadline>
# Ejemplo:
npx tsx src/cli.ts create "escrow-1" 10000000 addr_test1... +3600

# Release (firma el iniciador)
npx tsx src/cli.ts release <createTxHash>

# Reembolso (después del plazo)
npx tsx src/cli.ts refund <createTxHash>

# Cancel (ambas partes firman)
npx tsx src/cli.ts cancel <createTxHash>
```

## Despliegue en Preprod

- **Dirección del script**: `addr_test1wq6hs5fehvhpdy3xpykc79p427rlhlgw2pc6x70lp5f86rqt7t8qw`
- **Hash del script parametrizado**: `35785139bb2e169226092d8f14355787fbfd0e5071a379ff0d127d0c`
- **Hash del blueprint (sin parametrizar)**: `e68854e46a8e339167799fdf5c816a454d1ce65ee6c97e6742323e8a`
- **Red**: Preprod (network ID 0)
- **Fee sink**: `addr_test1qzttdu6d96klw8xvme7ctwuv0jg7xns0vm35ksv4l722aupyayzk39uascqj78hynwh3ax5w8ch5n9062k0vpnj3dlpsjt6afz`
- **Datum (7 campos)**: `initiator`, `beneficiary`, `initiator_payout`, `beneficiary_payout`, `deadline_ms`, `fee_bps`, `journal_ref` — los campos de pago son **direcciones base completas** (con stake incluido), por lo que Release/Refund/Cancel pagan la wallet real del usuario en lugar de una forma derivada (enterprise).

### Transacciones verificadas (Preprod)

Lifecyle verificado en el datum de 7 campos: **Crear → Release**, **Crear → Refund**, **Crear → Cancel**. Los pagos aterrizan en las direcciones base de las partes (`addr_test1q…`), confirmados inspeccionando los outputs de Blockfrost.

| Acción | Hash Tx | Bloque |
|--------|---------|--------|
| Crear (para Release) | `d2e9dec1952da7a38a75c6e93b173cc7ff7607aff7df734f6b113b20d1c9f8bd` | `5521688` |
| Release | `104ccf9c619862b3da542effbc16eeca4756859ebd43b7e20ae2fe3ea30e9373` | `5521690` |
| Crear (para Reembolso) | `5dae448995c575e1b41b7c3d7b3aa805b9ab58d99d0a21444586253ab2203126` | `5521694` |
| Reembolso | `bcdbde405c11afb14a8bb47b70db434854cc6a5fdfa7f153565c546886f56407` | `5521697` |
| Crear (para Cancel) | `e55a1a99a451527ccb8daacbc8f9cd4e515f591fb22284abbf17562f40e7fa86` | `5521705` |
| Cancel (ambas firmas) | `4c6b9892041ee5c0631eaacabc7d1888ccf97a5d98a59f00f42106424c7050d5` | `5521710` |
| Escrow activo | `6364ed7e75218afb70c2cc4d3e6c58acdcca870cdfaaf9a767dfa545aa808b57` | `5521715` |
| Crear (wallet real) | `ef55bf6e554722beae5632695271052cf004cc57a792d347dacbd640a06483eb` | `5521852` |
| Release (wallet real, 6.9825 tADA pagados) | `42e1985286a9919e4dbaba264790603cb3da19c6affde3fdad362136421bca29` | `5521863` |

### Hosting (Vercel + Render)

El repositorio envía con configuraciones listas para usar (no se requieren CLIs):

| Pieza | Host | Config | URL |
|-------|------|--------|-----|
| BFF (Fastify, construye y submite txs) | **Render** | [`render.yaml`](render.yaml) | <https://journalescrow-bff.onrender.com> |
| Frontend (React + Vite) | **Vercel** | [`vercel.json`](vercel.json) | <https://journalescrows-ruby.vercel.app> |

#### 1. Render (desplegar el BFF primero)

1. Render → **New → Blueprint** → conectar `guillermoemanuel/journalescrow` (Render detecta automáticamente `render.yaml`).
2. Después del primer deploy, setear las tres secretas en **Environment → Secrets/Env Vars** (son `sync: false` por diseño — **nunca cometas**):
   - `MNEMONIC` — wallet testnet del iniciador (mismo que `off-chain/.env.local`)
   - `BENEFICIARY_MNEMONIC` — wallet testnet del beneficiario
   - `DEMETER_API_KEY` — clave de indexador de cadena (mismo que `off-chain/.env.local`)
3. El build instala **aiken v1.1.24**, ejecuta `aiken build` (regenerando el `blueprint/plutus.json` que está en gitignore), lo empaqueta en la librería off-chain e instala las dependencias del backend. Comando de arranque: `npx tsx src/index.ts`.
4. Verificar: `https://journalescrow-bff.onrender.com/health` → `{"status":"ok"}`.

> *Las instancias gratuitas se apagan después de ~15 min inactivas; la primera petición después de ese tiempo tarda ~1 min (start frío).*

#### 2. Vercel (desplegar el frontend)

1. Vercel → **Add New → Project** → importar el mismo repositorio. Dejar **Root Directory** vacío (la raíz del repositorio); `vercel.json` establece `buildCommand` (`cd frontend && npm run build`) y `outputDirectory` (`frontend/dist`) mismo.
2. Si tu URL de Render difiere de la por defecto, edita `destination` en `vercel.json` a tu URL real `*.onrender.com` y redeploy — el frontend llama al BFF mediante rewrites `/api/*` de same-origin. No son necesarias variables de entorno en el frontend.
3. Deploy. No son necesarias variables de entorno en el frontend.

### Notas

- **Modo demo en vivo está ON** (`LIVE_MODE=true`): las dos sesiones de demo firman transacciones de Preprod con wallets del servidor. Las sesiones **no son autenticadas**, por lo que la UI muestra un banner permanente de advertencia pública — las wallets solo contienen test ADA, nunca fondos reales.
- Flujo de wallet (CIP-30, ej. Eternl/Lace) funciona independientemente del modo live: el BFF construye la transacción sin firmar y la wallet browser la firma.
- Ambas sesiones deben llegar a la **misma instancia BFF** (Render de un solo instancia) para que el hand-off de cancelación bidireccional se mantenga consistente.

### Cancelación bidireccional (wallets reales)

Cuando el iniciador y el beneficiario son wallets CIP-30 distintas, `Cancel` requiere ambas firmaturas en la misma transacción. El BFF orquest hand-off:

1. **A (iniciador)** hace clic en *Request cancel* → el BFF construye la tx sin firmar (A paga fees + collateral), A la firma con `signTx` (partial witness set), y la tx + witness set se **guarda en el BFF** (`POST /api/escrows/cancel/pending`).
2. **B (beneficiario)** ve un badge global en el Dashboard — *"🤝 Cancel pending — tu firma necesaria"* (o *"⏳ Cancel requested — esperando al otro"* si A todavía la tiene) — y puede aprobar desde la vista detallada del escrow, que hace polling cada 4 s.
3. B firma → el BFF fusiona ambas witness sets (`POST /api/tx/assemble`, Mesh fusiona v-keys con dedup) → B submite la transacción completa.

Notas:

- Los pending requests se **persisten en disco** (`backend/data/escrows-pending-cancel.json`) así que un reinicio del BFF nunca los pierde; caducan después de **24 h** (TTL) y pueden re-solicitarse.
- Ambas sesiones deben llegar a la **misma instancia BFF** (deploy de una sola instancia).
- A debe tener tADA para fees/collateral; si los UTxOs de A cambian entre la solicitud y la aprobación, la submission de B falla y A puede re-solicitar (el tx de cancel no tiene time-lock).
- Wallets CIP-30 compatibles que devuelven un `signTx` solo de witness set (ej. Lace) son requeridas; wallets no conformes fallan en `/tx/assemble` con un claro 400.
- El modo demo live (`?live=initiator` / `?live=beneficiary`) complementa el cancel solo cuando ambos lados son wallets de demo; las solicitudes de cancel con beneficiario externo son rechazadas con un claro 400.

### Dashboard: Acciones en-fila + Journal

Dos características frontend sobre el mismo BFF, compartidas por la vista detallada y el Dashboard para que la lógica de permisos viva en un solo lugar (`frontend/src/hooks/useEscrowActions.ts`):

- **Botones en-fila.** Cada escrow activo en el Dashboard ahora porta botones compactos 🚀 / ⏰ / 🤝 que ejecutan el flujo completo → build → sign → submit in-row (el click-through a la vista detallada sigue sin cambios — los botones detienen propagation). La misma matriz `getPermissions` impulsa el estado enabled/disabled; un badge de cancel pending co-firmado, un indicador "building…" en vivo, el polling de pending cancel cada 4 s y un tick de deadline cada 5 s. Al éxito, el escrow desaparecido de la lista y un banner verde enlaza la nueva tx a Cardanoscan.
- **Vista Journal** (`frontend/src/components/Journal.tsx`). Una vista basada en cadena de todo el historial de escrow — no solo lo que aún está activo — alimentada por el `GET /api/journal` reescrito. Cada evento se decodifica del datum server-side y se clasifica por su redeemer hash en `created` / `released` / `refunded` / `cancelled` (con fallback `unwound (refund/cancel)`). Las filas muestran tiempo, tipo, cantidad, ref del journal, tu rol, la altura del bloque y un enlace a **Cardanoscan** (`https://preprod.cardanoscan.io/transaction/{hash}`). Un filtro **"Only mine"** (por defecto encendido) mantiene el historial largo a tus propios escrows; la lista hace polling cada 10 s.

El menú Journal solo aparece cuando hay una wallet CIP-30 conectada (el modo live mantiene sus propias sesiones `?live=`).

### Configuración

Dos plantillas, ambas copiadas a archivos gitignorados:

| Plantilla | Copiar a | Propósito |
|----------|---------|-----------|
| `.env.example` | `.env` | Network, **clave provider preprod** (`BLOCKFROST_API_KEY` o `DEMETER_API_KEY`), CORS/port, flag opcional live-demo |
| `off-chain/.env.example` | `off-chain/.env.local` | `MNEMONIC` (wallet testnet desechable), `FEE_SINK_ADDRESS`, `BENEFICIARY_MNEMONIC` opcional |

```bash
# off-chain/.env.local
DEMETER_API_KEY=<your-demeter-key>       # o BLOCKFROST_API_KEY
MNEMONIC=<your-mnemonic>
FEE_SINK_ADDRESS=<treasury-address>      # Debe ser DIFFERENTE de la address de change wallet
# BENEFICIARY_MNEMONIC=<second-mnemonic> # Optional, para CLI cancel co-signing
```

Usa wallets desechables solo. `LIVE_MODE` (wallets demo del servidor) está **apagado** a menos que fijes `LIVE_MODE=true`; mantenlo apagado en cualquier despliegue público.

### On-chain: Aiken

```bash
just -f on-chain/Justfile build
just -f on-chain/Justfile test
```

### Off-chain: MeshJS

```bash
just -f off-chain/Justfile build
just -f off-chain/Justfile test
```

### Specification

Ver `spec/0001-protocol-spec.md` para la especificación EARS (18 requisitos).

### Pitch

- **Inglés**: [`pitch/journal-escrows-pitch.pdf`](pitch/journal-escrows-pitch.pdf)
- **Español**: [`pitch/journal-escrows-pitch-es.pdf`](pitch/journal-escrows-pitch-es.pdf)

### Equipo

**Zovicode** — Guillermo Emanuel Laiseca

### Licencia

Apache-2.0

---
*Traducción del README original. Para la versión en inglés, ver README.md.*