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

- **Script address**: `addr_test1wrl8up2ydwqwta49cmvyv5mqt6mz7tpdznwxvpk4qczsgkqkvamfw`
- **Validator hash**: `112e0bd726cc49ae95cc3379b59e5e38166f5d5c6c262ccebf4810f0`
- **Network**: Preprod (network ID 0)

### Example Transactions

| Action | Tx Hash | Block |
|--------|---------|-------|
| Create | `3ff1df2dcfe8394cd6f8fa088816e64005643b6b3105c2f6e94f8625b1647e28` | TBD |

## Configuration

Copy `.env.example` to `.env.local` and fill in:

```bash
DEMETER_API_KEY=<your-demeter-key>
MNEMONIC=<your-mnemonic>
FEE_SINK_ADDRESS=<treasury-address>  # Must be DIFFERENT from wallet change address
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