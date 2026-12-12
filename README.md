# Journal Escrows

A non-custodial conditional escrow dApp on Cardano Preprod, built with Aiken + MeshJS.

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

```bash
just build    # Build all components (on-chain first)
just test     # Run all tests
just clean    # Remove build artifacts
```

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

- **Script address**: `addr_test1wzg7xdxuplvvtu68kcd5guyuxjswxt4s7xc059y8055w5kg9evxkd`
- **Parameterized script hash**: `b94d1478b282f2fa8744de611f77e894dee93118cc31711342059de8`
- **Blueprint validator hash (unparameterized)**: `68baa860d19e5e36e085c02c6e5c2d656431c45c5331e497754a1970`
- **Network**: Preprod (network ID 0)
- **Fee sink**: `addr_test1qzttdu6d96klw8xvme7ctwuv0jg7xns0vm35ksv4l722aupyayzk39uascqj78hynwh3ax5w8ch5n9062k0vpnj3dlpsjt6afz`

### Verified Transactions (Preprod)

Full lifecycle verified: **Create → Release**, **Create → Refund**, **Create → Cancel**.

| Action | Tx Hash | Block |
|--------|---------|-------|
| Create (for Release) | `1fabf9090c5d6c1f980f340edddbaa06cad18f9c7e1ca8771ccd9c3f6c0e4d4c` | `5516587` |
| Release | `5a65397b938bc6b94d6fcae64f621189eb9b90eeb691fce96286cedf7004ed20` | `5516593` |
| Create (for Refund) | `36e36cea34e3c75770d91de6a2ec25721ac6f81eb7379ddc87434fa7d027afd7` | `5516595` |
| Refund | `1ca16bbcc36e4e97efed6ac74db46a597788e9bd39ede819f52577f7dde6646c` | `5516607` |
| Create (for Cancel) | `3687a6bc091afc5bc2f3ed81787beb5a9e78558d5fe3400948e75163cafc3e75` | `5516624` |
| Cancel | `b974d87f8f634a9e714aebc0158912ca383cba190b2e660c110767b30e4b5805` | `5516660` |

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

## Configuration

Copy `off-chain/.env.example` to `off-chain/.env.local` and fill in:

```bash
DEMETER_API_KEY=<your-demeter-key>       # or BLOCKFROST_API_KEY
MNEMONIC=<your-mnemonic>
FEE_SINK_ADDRESS=<treasury-address>      # Must be DIFFERENT from wallet change address
# BENEFICIARY_MNEMONIC=<second-mnemonic> # Optional, for CLI cancel co-signing
```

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

## Team

**Zovicode** — Guillermo Emanuel Laiseca

## License

Apache-2.0