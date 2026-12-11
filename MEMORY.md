# MEMORY.md — Journal Escrows (Zovicode)

> Living registry of architectural decisions, technical state, and progress.
> Updated at every milestone. Source of truth for agents and humans.

---

## Project Identity

| Field | Value |
|-------|-------|
| **Project** | Journal Escrows |
| **Team / Firm** | Zovicode (Guillermo Emanuel Laiseca) |
| **Repo** | `https://github.com/guillermoemanuel/journalescrow` |
| **Hackathon** | Cardano DevX 2026 (Always True / IOG) |
| **Dates** | 10 Dec 12:00 UTC → 13 Dec 18:00 UTC (hack) • 14–15 Dec (pitch) |
| **Stack** | Aiken 1.1.24 • MeshJS 2.0.1 • Node 22 • React 19 • Vite |

---

## Decision Log (Chronological)

### 2026-12-10 — Project Initialization
- **Repo created**: `guillermoemanuel/journalescrow` (public from commit 1)
- **Team name**: `Zovicode` (solo, Guillermo Emanuel)
- **Scaffold**: `cardano-init --name journalescrow --on-chain aiken --off-chain meshjs --devnet yaci`
- **First commit**: `fcbd7a9` — pure `cardano-init` scaffold (hackathon requirement ✅)
- **Dependencies pinned**: `aiken.lock`, `package-lock.json` committed (`13f361c`)

### 2026-12-10 — Spec v1 (EARS) + SPIKE-001
- **Spec**: `spec/0001-protocol-spec.md` — Journal Escrow protocol (EARS)
  - Actors: Initiator, Beneficiary, Protocol (feeSink), Journal (BFF)
  - 3 branches: Release (initiator auth), Refund (time-lock), Cancel (dual auth)
  - Datum `Terms { initiator, beneficiary, deadlineMs, feeBps, journalRef }`
  - Redeemer: `Release | Refund | Cancel` (Constr 0/1/2)
  - Invariants INV-1..5 (value preservation, branch exclusivity, time-bound, fee bound, no self-drain)
  - Journal model (off-chain, replayable)
- **SPIKE-001**: ContractsLibrary 0.2.0 composition verified
  - **On-chain**: `contracts_library/authorization.is_authorized` for Release/Cancel ✅
  - **Off-chain**: CL `common` (`Credential`, `addressToData`, `credentialToData`) + `authorization` ✅
  - **Escrow is a CL candidate** — new validator code is the judged novelty
  - **Time model**: POSIX-ms intervals (`validity_range`), not slots
  - **Credentials**: pluggable `Credential` (key | script) for future composition
  - **Result**: 6/6 tests green in scratch project (`spec/spikes/spike-001/REPORT.md`)

### 2026-12-10 — On-Chain Implementation
- **Validator**: `on-chain/validators/escrow.ak`
  - Parameter: `feeSink: Address` (protocol treasury)
  - Branches: Release (auth initiator), Refund (interval ≥ deadlineMs), Cancel (auth both)
  - Fee calc: `fee = floor(totalLovelace * feeBps / 10000)` on-chain
  - **Fixed**: Use resolved input value (not sum of outputs) for fee calculation
  - **Fixed**: Per-asset fee scaling (`scale_by`) matching spec VR-1
  - **Fixed**: Refund/Cancel allow change output alongside full value to initiator
  - **Tests**: 10/10 green (verified via Aiken probes)
  
### 2026-12-10 — Off-Chain Implementation
- **Contract**: `off-chain/src/contract.ts`
  - **Fixed**: Datum encoding wrapped in `mConStr0([...])` for `Option<Terms>` (probe verified)
  - **Fixed**: `readTerms` unwraps `Some` wrapper (Constr 0 [Terms])
  - **Fixed**: `releaseEscrow` computes fee per-asset against escrow value only
  - **Fixed**: Added `scaleByPerAsset` and `subtractAssets` helpers
  
- **CLI**: `off-chain/src/cli.ts`
  - **Fixed**: `create` accepts real beneficiary (bech32 or key hash) and deadline (absolute or relative)
  - **Fixed**: Derives initiator from wallet's payment key hash
  - **Fixed**: Uses token name as journalRef
  
- **Config**: `.env.local`
  - **Fixed**: `FEE_SINK_ADDRESS` set to distinct address (not wallet change address)

### 2026-12-10 — Preprod Deployment
- **Script address**: `addr_test1wrl8up2ydwqwta49cmvyv5mqt6mz7tpdznwxvpk4qczsgkqkvamfw`
- **First escrow**: tx `3ff1df2dcfe8394cd6f8fa088816e64005643b6b3105c2f6e94f8625b1647e28`
- **Tests**: On-chain 10/10, off-chain 2/2 (integration skipped, no devnet)
  - `mint == []` enforced (no mint/burn in terminal branches)
  - Domain checks: `feeBps ∈ [0,10000]`, `deadlineMs ≥ 0`, `journalRef ≤ 32 bytes`
  - Uses `contracts_library/authorization.is_authorized` + `aiken/interval`
- **Tests**: 10/10 green (3 Release, 3 Refund, 2 Cancel, 2 domain)
- **Blueprint**: `just build-on-chain` → `escrow.escrow.spend` + `escrow.escrow.else` in `blueprint/plutus.json`

### 2026-12-10 — Off-Chain Implementation
- **Package**: `@contracts-library/meshjs@0.2.0` + `@meshsdk/core@2.0.1`
- **Core**: `off-chain/src/contract.ts` — `EscrowContract` class
  - T1 `createEscrow(params)` — locks value at escrow address with inline datum
  - T2 `releaseEscrow(utxo)` — Release: net to beneficiary + fee to feeSink
  - T3 `refundEscrow(utxo)` — Refund: full value to initiator, `validity({from: deadlineMs})`
  - T4 `cancelEscrow(utxo)` — Cancel: dual auth, full value to initiator
  - `getEscrowUtxo(txHash)` — finds escrow output by inline datum
  - `readTerms(utxo)` — parses on-chain datum back to typed `OnChainTerms`
  - `payoutAddress(cred)` — key credential → bech32 payment address (MVP only)
- **Node helpers**: `off-chain/src/node.ts` — env loading, provider/wallet factory
- **CLI**: `off-chain/src/cli.ts` — `create | release | refund | cancel` commands
- **Tests**: 2 unit tests pass (blueprint bundling + contract instantiation)
- **Build**: `just build-off-chain` ✅ (bundles 2 validators)

### 2026-12-10 — Full Stack Baseline
- `just build` ✅ (on-chain + off-chain)
- `just test` ✅ (10 on-chain + 2 off-chain; devnet skip on Windows)
- CI-ready: `CARDANO_INIT_REQUIRE_DEVNET=1` will run live devnet on Linux

---

## Current Technical State

| Component | Status | Notes |
|-----------|--------|-------|
| **On-chain validator** | ✅ Done | `escrow.ak` + 10 tests |
| **Off-chain bindings** | ✅ Done | T1–T4 + helpers |
| **Blueprint** | ✅ Synced | `blueprint/plutus.json` has 2 validators |
| **Tests** | ✅ Green | `just test` passes |
| **Preprod deploy** | ⬜ Pending | Need `aiken build` → submit tx → extract addresses |
| **Frontend** | ⬜ Not started | React + Vite + Tailwind + shadcn/ui |
| **BFF (Fastify)** | ⬜ Not started | WS + REST for journal |
| **`just frontend`** | ⬜ Not started | Single-command dev |
| **Pitch PDF** | ⬜ Not started | Business model + profitability |
| **README** | ⚠️ Partial | Needs addresses, commands, `.env.example` |

---

## Open Risks & Mitigations

| Risk | Likelihood | Impact | Mitigation |
|------|------------|--------|------------|
| Preprod deploy fails (tx too large / collateral) | Medium | High | Test with small values first; use `aiken build --trace` |
| Frontend wallet connection flaky (CIP-30) | Medium | High | Use `meshjs` `BrowserWallet` + fallback to `Eternl`/`Lace` |
| Devnet e2e not testable on Windows | High | Medium | CI (Linux) runs `CARDANO_INIT_REQUIRE_DEVNET=1` |
| Fee sink address not funded on Preprod | Low | Medium | Fund from testnet faucet before deploy |
| Time-lock off by 1 slot / ms boundary | Medium | High | Property tests + explicit `validity({from: deadlineMs})` |
| Pitch not ready by 15 Dec | Medium | High | Draft by Day 2; iterate daily |

---

## Immediate Next Actions (Priority Order)

1. **Deploy to Preprod**
   - `cd on-chain && aiken build`
   - Submit Create tx (lock 10 ADA) → get script address + policy IDs
   - Update `README.md` with addresses

2. **Frontend Scaffold**
   - `npm create vite@latest frontend -- --template react-ts`
   - Tailwind + shadcn/ui + MeshJS `BrowserWallet`
   - Pages: Connect → Create Escrow → Dashboard (polling) → Release/Refund/Cancel

3. **BFF (Fastify)**
   - `backend/` with `fastify` + `@fastify/websocket`
   - Poll Preprod (Blockfrost/Koios) for escrow UTxOs → WS `/journal`
   - `GET /api/escrows`, `GET /api/escrows/:id`, `GET /api/journal`

4. **`just frontend` Integration**
   - Extend root `Justfile` with `frontend:` target
   - Concurrent `vite dev` + `tsx backend/index.ts`

5. **Pitch & Video**
   - 8-slide deck: Problem → Solution → Architecture → Security → Business → Traction → Ask
   - 3-min demo: Connect wallet → Create → Live dashboard → Release → Profitability

6. **README Polish**
   - Team, overview, commands, `.env.example`, addresses, security notes, profitability

---

## Key Technical References

| Artifact | Location |
|----------|----------|
| Spec (EARS) | `spec/0001-protocol-spec.md` |
| SPIKE-001 Report | `spec/spikes/spike-001/REPORT.md` |
| On-chain validator | `on-chain/validators/escrow.ak` |
| Off-chain bindings | `off-chain/src/contract.ts` |
| Node helpers | `off-chain/src/node.ts` |
| CLI | `off-chain/src/cli.ts` |
| Tests | `off-chain/src/contract.test.ts` |
| Blueprint | `blueprint/plutus.json` |
| Constitution | `docs/constitution.md` |

---

## Environment Variables (for `.env.example`)

```bash
# Root .env (shared)
CARDANO_NETWORK=preprod
# INDEXER_URL=... (set by devnet's `just dev` or omitted for Blockfrost)

# Off-chain .env.local (gitignored)
MNEMONIC="your testnet mnemonic"
DEMETER_API_KEY="your-demeter-key"  # or Blockfrost project ID
FEE_SINK_ADDRESS="addr_test1..."  # protocol treasury on preprod
PROVIDER_KEY="blockfrost|koios key"
```

---

## Hackathon Deadlines (UTC)

| Date | Event |
|------|-------|
| **10 Dec 12:00** | Hackathon opens — repo created, first commit pushed |
| **10 Dec 23:59** | Kickoff form submitted (team, repo URL) |
| **13 Dec 18:00** | **Submission deadline** — final commit SHA + repo URL + hosted frontend |
| **14 Dec** | Pre-screening → shortlist announced |
| **15 Dec** | Shortlist presentations (20 min recorded) OR pitch PDF upload by 18:00 |
| **20 Dec 18:00** | Winners notified |
| **28 Dec 12:00** | Prize claim deadline (KYC + wallet verification) |

---

## Notes for Agents

- **Always** read `spec/0001-protocol-spec.md` before touching validator or builder code.
- **Never** commit secrets. `.env.local` is gitignored; `.env.example` is the template.
- **Run** `just test` before any push. Green = good.
- **Preprod addresses** in README are the ultimate proof of completion.
- **Pitch PDF** must be in final commit (or uploaded by 15 Dec 18:00 if shortlisted).

---

*Last updated: 2026-12-10 (commit `d591013`)*
*Next review: after Preprod deploy*