# Journal Escrows

A non-custodial conditional escrow dApp on Cardano Preprod, built with Aiken + MeshJS.

[Versión en español](README-es.md)

## Overview

Journal Escrows enables conditional value transfers with three terminal branches:
- **Release**: Initiator authorizes payment to beneficiary (fee goes to protocol treasury)
- **Refund**: Time-lock expires, full value returns to initiator
- **Cancel**: Both parties co-sign to unwind the escrow

## Architecture

```
journalescrow/
├── Justfile                    # Task orchestration
├── AGENTS.md                   # Guidance for AI coding agents
├── on-chain/                   # Aiken validators
├── off-chain/                  # MeshJS transaction builders
├── devnet/                     # Yaci DevKit (local devnet)
├── blueprint/                  # CIP-57 Plutus blueprint
├── spec/                       # Protocol specification (EARS)
├── docs/                       # Design documentation
└── README.md
```

## Quick Start

Prerequisites: [just](https://github.com/casey/just), Aiken v1.1.24, Node 22.

```bash
# 1. Configure (both files are gitignored; never commit real keys)
cp .env.example .env                              # add BLOCKFROST_API_KEY (or DEMETER_API_KEY) for preprod
cp off-chain/.env.example off-chain/.env.local    # test-wallet MNEMONIC and FEE_SINK_ADDRESS

# 2. Build and test
just build    # Build all components (on-chain first)
just test     # Aiken tests, off-chain tests and the devnet end-to-end test
just clean    # Remove build artifacts

# 3. Run the app against preprod (single command)
just frontend # Backend (Fastify) on :3001 + frontend (Vite) on :5173
```

Then open <http://localhost:5173> and connect a CIP-30 wallet on Preprod. The
frontend talks to the backend through the `/api` proxy, and the backend uses the
preprod provider key from `.env`, so no key is ever shipped to the browser.

## CLI Usage

```bash
cd off-chain

# Create an escrow
npx tsx src/cli.ts create <tokenName> <lovelace> <beneficiary> <deadline>
# Example:
npx tsx src/cli.ts create "escrow-1" 10000000 addr_test1... +3600

# Release (initiator signs)
npx tsx src/cli.ts release <createTxHash>

# Refund (after deadline)
npx tsx src/cli.ts refund <createTxHash>

# Cancel (both parties co-sign)
npx tsx src/cli.ts cancel <createTxHash>
```

## Preprod Deployment

- **Script address**: `addr_test1wq6hs5fehvhpdy3xpykc79p427rlhlgw2pc6x70lp5f86rqt7t8qw`
- **Parameterized script hash**: `35785139bb2e169226092d8f14355787fbfd0e5071a379ff0d127d0c`
- **Blueprint validator hash (unparameterized)**: `e68854e46a8e339167799fdf5c816a454d1ce65ee6c97e6742323e8a`
- **Network**: Preprod (network ID 0)
- **Fee sink**: `addr_test1qzttdu6d96klw8xvme7ctwuv0jg7xns0vm35ksv4l722aupyayzk39uascqj78hynwh3ax5w8ch5n9062k0vpnj3dlpsjt6afz`
- **Datum (7 fields)**: `initiator`, `beneficiary`, `initiator_payout`,
  `beneficiary_payout`, `deadline_ms`, `fee_bps`, `journal_ref` — the payout
  fields are full **base addresses** (stake included), so Release/Refund/Cancel
  pay the wallet's displayed address instead of a derived payment-only
  (enterprise) form.

### Verified Transactions (Preprod)

Full lifecycle verified on the 7-field datum: **Create → Release**,
**Create → Refund**, **Create → Cancel**. Payouts land on the parties' base
addresses (`addr_test1q…`), confirmed via Blockfrost output inspection.

| Action | Tx Hash | Block |
|--------|---------|-------|
| Create (for Release) | `d2e9dec1952da7a38a75c6e93b173cc7ff7607aff7df734f6b113b20d1c9f8bd` | `5521688` |
| Release | `104ccf9c619862b3da542effbc16eeca4756859ebd43b7e20ae2fe3ea30e9373` | `5521690` |
| Create (for Refund) | `5dae448995c575e1b41b7c3d7b3aa805b9ab58d99d0a21444586253ab2203126` | `5521694` |
| Refund | `bcdbde405c11afb14a8bb47b70db434854cc6a5fdfa7f153565c546886f56407` | `5521697` |
| Create (for Cancel) | `e55a1a99a451527ccb8daacbc8f9cd4e515f591fb22284abbf17562f40e7fa86` | `5521705` |
| Cancel (both signers) | `4c6b9892041ee5c0631eaacabc7d1888ccf97a5d98a59f00f42106424c7050d5` | `5521710` |
| Active demo escrow | `6364ed7e75218afb70c2cc4d3e6c58acdcca870cdfaaf9a767dfa545aa808b57` | `5521715` |
| Create (real wallet) | `ef55bf6e554722beae5632695271052cf004cc57a792d347dacbd640a06483eb` | `5521852` |
| Release (real wallet, 6.9825 tADA paid) | `42e1985286a9919e4dbaba264790603cb3da19c6affde3fdad362136421bca29` | `5521863` |


## Hosting (Vercel + Render)

The repo ships ready-to-use configs for both hosts (no CLIs required):

| Piece | Host | Config | URL |
|-------|------|--------|-----|
| BFF (Fastify, builds & submits txs) | **Render** | [`render.yaml`](render.yaml) | <https://journalescrow-bff.onrender.com> |
| Frontend (React + Vite) | **Vercel** | [`vercel.json`](vercel.json) | <https://journalescrows-ruby.vercel.app> |

### 1. Render (deploy the BFF first)

1. Render → **New → Blueprint** → connect `guillermoemanuel/journalescrow`
   (Render detects `render.yaml` automatically).
2. After the first deploy, set the three secrets in
   **Environment → Secrets/Env Vars** (they are `sync: false` on purpose —
   never commit them):
   - `MNEMONIC` — initiator test wallet (same as `off-chain/.env.local`)
   - `BENEFICIARY_MNEMONIC` — beneficiary test wallet
   - `DEMETER_API_KEY` — chain indexer key (same as `off-chain/.env.local`)
3. The build installs aiken **v1.1.24**, runs `aiken build` (regenerating the
   gitignored `blueprint/plutus.json`), bundles it into the off-chain library
   and installs the backend deps. Start command: `npx tsx src/index.ts`.
4. Verify: `https://journalescrow-bff.onrender.com/health` → `{"status":"ok"}`.

> Free instances spin down after ~15 min idle; the first request after that
> takes ~1 min (cold start).

### 2. Vercel (deploy the frontend)

1. Vercel → **Add New → Project** → import the same repo. Leave
   **Root Directory** empty (the repo root); `vercel.json` sets
   `buildCommand` (`cd frontend && npm run build`) and
   `outputDirectory` (`frontend/dist`) itself.
2. If your Render URL differs from the default, edit `destination` in
   `vercel.json` to your actual `*.onrender.com` URL and redeploy — the
   frontend calls the BFF through same-origin `/api/*` rewrites.
3. Deploy. No frontend env vars are required.

### Notes

- **Live demo mode is ON** (`LIVE_MODE=true`): the two demo sessions sign
  Preprod transactions with the server-side test wallets. The sessions are
  **not authenticated**, so the UI shows a permanent public-demo warning —
  the wallets hold test ADA only, never real funds.
- Wallet flow (CIP-30, e.g. Eternl/Lace) works independently of live mode:
  the BFF builds the unsigned transaction and the browser wallet signs it.
- Both demo sessions must reach the **same BFF instance** (Render single
  instance) so the two-party cancel hand-off stays consistent.

## Two-Party Cancel (Real Wallets)

When the initiator and beneficiary are different CIP-30 wallets, `Cancel` requires
both signatures on the same transaction. The BFF orchestrates the hand-off:

1. **A (initiator)** clicks *Request cancel* → the BFF builds the unsigned tx (A
   pays fees + collateral), A signs it with `signTx` (partial witness set), and
   the tx + witness set is **parked in the BFF** (`POST /api/escrows/cancel/pending`).
2. **B (beneficiary)** sees a global badge in the Dashboard —
   *“🤝 Cancel pending — your co-sign needed”* (or *“⏳ Cancel requested — waiting
   for the other party”* if A is still holding it) — and can approve from the
   escrow detail view, which polls every 4 s.
3. B co-signs → the BFF merges both witness sets (`POST /api/tx/assemble`, Mesh
   unions v-keys with dedup) → B submits the complete transaction.

Notes:

- Pending requests are **persisted to disk** (`backend/data/escrows-pending-cancel.json`)
  so a BFF restart never drops a request; entries expire after **24 h** (TTL) and
  can simply be re-requested.
- Both sessions must hit the **same BFF instance** (single-instance deploy).
- A must have tADA for fees/collateral; if A's UTxOs change between request and
  approval, B's submission fails and A can re-request (the cancel tx has no time-lock).
- Compatible CIP-30 wallets that return a witness-set-only `signTx` (e.g. Lace) are
  required; non-conforming wallets fail at `/tx/assemble` with a clear 400.
- Live demo mode (`?live=initiator` / `?live=beneficiary`) complements the cancel
  only when both sides are demo wallets; external-beneficiary cancel requests are
  rejected with a clear 400.

## Dashboard: In-Row Actions + Journal

Two frontend features on top of the same BFF, shared by the detail view and the
Dashboard so the permission logic lives in one place
(`frontend/src/hooks/useEscrowActions.ts`):

- **Row action buttons.** Each active-escrow card in the Dashboard now carries
  compact 🚀 / ⏰ / 🤝 buttons that run the full build → sign → submit flow
  in-row (the card's click-through to the detail view still works unchanged —
  the buttons stop propagation). The same `getPermissions` matrix drives the
  enable/disable state; a co-signed *cancel requested* badge, a live "building…"
  indicator, the 4 s pending-cancel poll and a 5 s deadline tick all come from
  the hook. On success the spent escrow drops off the list and a green banner
  links the new tx to Cardanoscan.
- **Journal view** (`frontend/src/components/Journal.tsx`). A chain-based view
  of the **full escrow history** — not just what is still active — fed by the
  rewritten `GET /api/journal`. Each event is decoded server-side from the
  inline datum and classified by its redeemer hash into `created` / `released`
  / `refunded` / `cancelled` (with an `unwound (refund/cancel)` fallback). Rows
  show time, type, amount, journal ref, your role, the block height and a
  **Cardanoscan** link (`https://preprod.cardanoscan.io/transaction/{hash}`).
  An "Only mine" filter (on by default) keeps the long history to your own
  escrows; the list auto-refreshes every 10 s.

The Journal menu item appears only when a CIP-30 wallet is connected (live
demo mode keeps its own `?live=` sessions).

## Configuration

Two templates, both copied to gitignored files:

| Template | Copy to | Purpose |
|----------|---------|---------|
| `.env.example` | `.env` | Network, **preprod provider key** (`BLOCKFROST_API_KEY` or `DEMETER_API_KEY`), CORS/port, optional live-demo flag |
| `off-chain/.env.example` | `off-chain/.env.local` | `MNEMONIC` (throwaway test wallet), `FEE_SINK_ADDRESS`, optional `BENEFICIARY_MNEMONIC` |

```bash
# off-chain/.env.local
DEMETER_API_KEY=<your-demeter-key>       # or BLOCKFROST_API_KEY
MNEMONIC=<your-mnemonic>
FEE_SINK_ADDRESS=<treasury-address>      # Must be DIFFERENT from wallet change address
# BENEFICIARY_MNEMONIC=<second-mnemonic> # Optional, for CLI cancel co-signing
```

Use throwaway test wallets only. `LIVE_MODE` (server-side demo wallets) is off
unless you set `LIVE_MODE=true`; keep it off on any public deployment.

## On-chain: Aiken

```bash
just -f on-chain/Justfile build
just -f on-chain/Justfile test
```

## Off-chain: MeshJS

```bash
just -f off-chain/Justfile build
just -f off-chain/Justfile test
```

## Specification

See `spec/0001-protocol-spec.md` for the EARS specification (18 requirements).

## Pitch

Business case and revenue model:

- English: [`pitch/journal-escrows-pitch.pdf`](pitch/journal-escrows-pitch.pdf)
- Español: [`pitch/journal-escrows-pitch-es.pdf`](pitch/journal-escrows-pitch-es.pdf)

## Team

**Zovicode** — Guillermo Emanuel Laiseca

## License

Apache-2.0