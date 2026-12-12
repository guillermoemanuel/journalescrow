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