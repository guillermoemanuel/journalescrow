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

### 2026-12-11 — Preprod Fixes, Security Hardening & Verification
- **On-chain (`on-chain/validators/escrow.ak`)**:
  - Added single-escrow-input check (`list.count(inputs, ... own_payment_cred) == 1`) to prevent double-satisfaction attacks.
  - Added **VR-4 (Termination)** (`list.all(outputs, ... != own_payment_cred)`) to block script re-locking.
  - Prevented `fee_sink == beneficiary_addr` overlap when `expected_fee` is non-zero.
  - Expanded `aiken check` suite to **20/20** unit tests (covering withdraw-0 `Script` auth, native assets, double satisfaction, VR-4, domain bounds).
- **Off-chain (`off-chain/src/contract.ts`, `node.ts`, `cli.ts`)**:
  - Fixed double-wrapped `Some(Terms)` datum in `createEscrow` and `readTerms` (Plutus V3 already wraps inline datum in `Option<Data>` via `ScriptInfo`).
  - Wired `@contracts-library/meshjs` `authorizationParts` in `releaseEscrow` and `cancelEscrow` so `extra_signatories` / `withdrawals` are populated.
  - Rounded `validFrom` up to slot boundary (`slotAt(deadlineMs, "up")`) in `refundEscrow`.
  - Validated `FEE_SINK_ADDRESS` in `loadEnv()` and `EscrowContract`, added `createEscrow` pre-validation, removed `any` casts, added `BENEFICIARY_MNEMONIC` co-sign support in `cli.ts`, updated `contract.integration.test.ts` to `EscrowContract`, and removed scratch scripts.
- **Preprod Deployment Verified**:
  - **Script address**: `addr_test1wzg7xdxuplvvtu68kcd5guyuxjswxt4s7xc059y8055w5kg9evxkd`
  - **Parameterized script hash**: `b94d1478b282f2fa8744de611f77e894dee93118cc31711342059de8`
  - **Create (Release)**: `1fabf9090c5d6c1f980f340edddbaa06cad18f9c7e1ca8771ccd9c3f6c0e4d4c` (block `5516587`)
  - **Release**: `5a65397b938bc6b94d6fcae64f621189eb9b90eeb691fce96286cedf7004ed20` (block `5516593`)
  - **Create (Refund)**: `36e36cea34e3c75770d91de6a2ec25721ac6f81eb7379ddc87434fa7d027afd7` (block `5516595`)
  - **Refund**: `1ca16bbcc36e4e97efed6ac74db46a597788e9bd39ede819f52577f7dde6646c` (block `5516607`)
  - **Create (Cancel)**: `3687a6bc091afc5bc2f3ed81787beb5a9e78558d5fe3400948e75163cafc3e75` (block `5516624`)
  - **Cancel**: `b974d87f8f634a9e714aebc0158912ca383cba190b2e660c110767b30e4b5805` (block `5516660`)
  - **Tests**: On-chain **20/20**, Off-chain **5/5** (local Plutus V3 evaluation included; devnet integration skipped on Windows)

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

### 2026-12-12 — Two-Party Cancel (Real Wallets) + Dashboard Badge
- **`backend/src/routes/escrows.ts`**:
  - `pendingCancels` Map → **persisted to disk** (`backend/data/escrows-pending-cancel.json`): load on boot, persist on set/delete, **24 h TTL** prune on load + on GET (kills zombie requests, survives restarts/multi-instance hand-off).
- **`frontend/src/components/Dashboard.tsx`**:
  - Global badge polling `/api/escrows/cancel/pending` every 5 s:
    - amber **“🤝 Cancel pending — your co-sign needed”** (other party requested, role ≠ observer)
    - muted **“⏳ Cancel requested — waiting for the other party”**
- **Verified**: backend `tsc` + frontend `tsc -b && vite build` green; smoke test POST → kill → restart → GET still present → DELETE clears file (`[]`).
- **Flow (two real wallets)**: A builds+parks (A pays fees/collateral) → B polls (4 s in escrow view, 5 s badge in Dashboard) → co-sign → BFF merges witness sets via `/tx/assemble` (Mesh `addVKeyWitnessSetToTransaction` **unions with dedup by vkey** — verified in `@meshsdk/core-cst` source) → B submits. On-chain Cancel requires `is_authorized(initiator) && is_authorized(beneficiary)`; no time-lock on cancel, so approval can happen any time later.

### 2026-12-10 — Full Stack Baseline
- `just build` ✅ (on-chain + off-chain)
- `just test` ✅ (10 on-chain + 2 off-chain; devnet skip on Windows)
- CI-ready: `CARDANO_INIT_REQUIRE_DEVNET=1` will run live devnet on Linux

### 2026-12-12 — Option B Symmetric: Full Base-Address Payouts
- **Problem**: datum stored only PKHs; Release/Refund/Cancel derived a
  payment-only (**enterprise**) address, so funds landed on `addr_test1v…`
  while wallets display the base `addr_test1q…` — looked like "no deposit"
  (same key, not lost).
- **On-chain (`on-chain/validators/escrow.ak`)** — datum `Terms` now has
  **7 fields**: added `initiator_payout: Address` + `beneficiary_payout: Address`
  (full base address, stake included) after the two `Credential`s. Branches pay
  `beneficiary_payout` (Release) / `initiator_payout` (Refund/Cancel).
  - **Fixed**: value checks relaxed from `same_value` (exact) to `covers` (≥) in
    all three branches — with Option B the payout address *is* the payer's change
    address, so exact equality would reject a legitimate tx (change merges into
    the payout output). Same coverage criterion the fee check already used.
  - `addr_of` kept for tests only; new `success_release_base_payout` test covers
    the stake-included (`with_delegation_key`) path. **21/21 tests**.
- **Off-chain**: `EscrowTerms`/`CreateEscrowParams` gain `initiatorPayout` /
  `beneficiaryPayout` (bech32); `termsDatum` serializes with `addressToData`;
  new `dataToAddress` inverts it; `parseEscrowTerms(plutusData, networkId=0)`;
  `assertPayoutMatches` (payout PKH must equal its credential) called from
  `validateCreateParams`; `payoutAddress()` removed. **5/5 tests**.
- **Backend**: `/api/escrows/create` passes the full bech32 initiator/
  beneficiary addresses as payouts; `GET /api/escrows` exposes
  `initiatorPayout`/`beneficiaryPayout`; `/live/create` pays to the session's
  base address; `/live/status` `payoutAddress` now equals the wallet address.
- **Frontend**: `EscrowSummary`/`ApiEscrow` carry the payout addresses;
  Dashboard & EscrowActions display the real payout address (fallback to
  enterprise form for old datums); LiveView card shows "escrows pay to this
  address ✓".
- **Redeploy (new script, datum incompatible with old escrows)**:
  - **Script address**: `addr_test1wq6hs5fehvhpdy3xpykc79p427rlhlgw2pc6x70lp5f86rqt7t8qw`
  - **Parameterized hash**: `35785139bb2e169226092d8f14355787fbfd0e5071a379ff0d127d0c`
  - **Blueprint hash**: `e68854e46a8e339167799fdf5c816a454d1ce65ee6c97e6742323e8a`
  - Helper: `backend/derive-script-addr.mjs` (blueprint → parameterized address).
- **Verified live on Preprod** (outputs inspected via Blockfrost — all payouts
  land on `addr_test1q…` base addresses):
  - Create→Release `d2e9dec1…`/`104ccf9c…` (blocks 5521688/5521690); beneficiary
    received **2.9925 tADA** (3 ADA − 0.25%) on its base address.
  - Create→Refund `5dae4489…`/`bcdbde40…` (5521694/5521697); 3 ADA + change both
    on the initiator's base address (`covers` fix holds in production).
  - Create→Cancel `e55a1a99…`/`4c6b9892…` (5521705/5521710), dual signature.
  - Active demo escrow `6364ed7e…` (5521715).
  - **Note**: 7-field datum raised min-ADA to ~2.013 — create with ≥ 3 ADA.
- **Tests**: `just build` + `just test` green (21 on-chain + 5 off-chain).

### 2026-12-12 — Deploy Configs (Vercel + Render)
- **Decision** (user): configs prepared in-repo, deployed manually by the user;
  **LIVE_MODE stays ON publicly with a visible warning** (test ADA only, demo
  sessions are unauthenticated); validator bytecode regenerated **on Render's
  build** with aiken (no artifacts committed).
- **`render.yaml`** (repo root): web service `journalescrow-bff`, free plan,
  health `/health`. Build: aiken-installer **v1.1.24** → `aiken build` → copy
  `plutus.json` to `blueprint/` → `off-chain npm install` + `bundle-blueprint`
  → `backend npm install`. Start: `cd backend && npx tsx src/index.ts`
  (`tsx` moved to backend **dependencies** so it survives `--omit=dev`).
  Secrets `sync: false` (set in dashboard): `MNEMONIC`, `BENEFICIARY_MNEMONIC`,
  `DEMETER_API_KEY`; `FEE_SINK_ADDRESS`/`CARDANO_NETWORK`/`LIVE_MODE` pinned.
- **`vercel.json`** (repo root): `installCommand` no-op (root has no
  package.json), `buildCommand` = frontend install+`tsc -b && vite build`,
  `outputDirectory` = `frontend/dist`, rewrite `/api/:path*` →
  `https://journalescrow-bff.onrender.com/api/:path*` (same-origin proxy, so
  CORS is a non-issue; no SPA fallback needed — the app has no router).
- **UI**: permanent amber warning banner in `LiveView` (shared, unauthenticated
  demo wallets; test ADA only).
- **README**: new "Hosting (Vercel + Render)" section with step-by-step
  deploy + secret setup.

### 2026-12-12 — Real-Wallet e2e + In-Row Actions & Chain Journal
- **Real-wallet e2e verified on Preprod** (external CIP-30 wallet, *not* the
  demo mnemonics): Create `ef55bf6e…` (block `5521852`, 7 tADA, journalRef
  "prueba fondo en billetera real") → Release `42e19852…` (5521863) paid
  **6.9825 tADA** to the real wallet's base address; the fee sink kept the
  min-ADA floor. The deposit initially looked "missing" — it was a wallet-sync
  delay, not a bug (user confirmed).
- **In-row Dashboard actions** (`frontend/src/hooks/useEscrowActions.ts`): the
  whole build→sign→submit flow (single- and two-party cancel, 4 s pending poll,
  5 s deadline tick, permission matrix) extracted into one hook shared by the
  detail view (`EscrowActions`) and each Dashboard row (compact 🚀/⏰/🤝 buttons,
  `stopPropagation`, refetch + Cardanoscan banner on success). The click-through
  expanded detail is unchanged.
- **Chain-based Journal** (`frontend/src/components/Journal.tsx` + rewritten
  `GET /api/journal`): full on-chain history decoded server-side (datum + type
  `created | released | refunded | cancelled`), "Only mine" filter **on by
  default**, 10 s poll. Spends are classified by the **redeemer's Plutus Data
  hash** — the on-chain `Action` enum carries no payload, so each constructor
  encodes to a constant (Release `d87980` / Refund `d87a80` / Cancel `d87b80`)
  and hashes to a fixed blake2b-256 (verified against known txs). Fallback
  counts vkey witnesses (2 ⇒ co-signed cancel) then labels `unwound
  (refund/cancel)`.
- **Cardanoscan links** (`https://preprod.cardanoscan.io/transaction/{hash}`)
  shared from `frontend/src/lib/explorer.ts` in the Dashboard detail, every
  Journal row, and the LiveView notice.
- **Docs**: README verified-tx rows + new "Dashboard: In-Row Actions + Journal"
  section (later retitled to "Frontend: Workspace UI + In-Row Actions + Chain
  Journal" after the restyle). No validator/spec change (this feature set
  touches no on-chain code).
- **Tests**: backend `tsc --noEmit` + frontend `tsc --noEmit` green; `GET
  /api/journal` returned 15 decoded events classified correctly (4 released /
  8 created / 2 cancelled / 1 refunded).

### 2026-12-12 — Frontend Restyle: Workspace Shell (user)
- **User restyle** (agent-reviewed): the frontend became a "workspace" shell —
  sidebar (**Overview** / **My escrows** / **Transaction journal** + a
  **Create escrow** tool + Preferences/Help Radix dialogs), topbar with
  breadcrumb + network badge + `WalletConnect`, trust footer.
- **New components**: `Overview.tsx` (landing when disconnected; when
  connected, portfolio metrics — total locked / active / next refund deadline —
  plus a top-5 table, mine first) and `LoadingSkeleton.tsx`.
- **Design system**: Tailwind v4 `@theme inline` tokens; new semantic colors
  (`--success`, `--warning`, `--violet`) replaced ad-hoc hex classes across
  all components; DM Sans (UI) + Manrope (display) via Google Fonts; own
  favicon; new deps `lucide-react`, `sonner` (toasts),
  `@radix-ui/react-dialog`.
- **UX polish**: `LiveView` fatal message is now public-facing (no `.env`
  details); toasts replace inline notices in CreateEscrow / LiveView /
  Journal / Dashboard.
- **Notes**: `frontend-refactor.zip` at the repo root is a local artifact —
  added `*.zip` to `.gitignore`, never commit it. JS bundle 85 → 114 KB gzip
  (new deps; acceptable for the demo).
- **Verified**: `tsc --noEmit` + `npm run build` green after the restyle.


---

## Current Technical State

| Component | Status | Notes |
|-----------|--------|-------|
| **On-chain validator** | ✅ Done | `escrow.ak` + 21 unit tests (7-field datum with base-address payouts, VR-4 + anti double-satisfaction) |
| **Off-chain bindings** | ✅ Done | T1–T4 + CL `authorizationParts` + payout addresses + 5 unit tests (incl. Plutus V3 eval) |
| **Blueprint** | ✅ Synced | `blueprint/plutus.json` has 2 validators |
| **Tests** | ✅ Green | 21 on-chain + 5 off-chain |
| **Preprod deploy** | ✅ Verified | `addr_test1wq6hs5fehvhpdy3xpykc79p427rlhlgw2pc6x70lp5f86rqt7t8qw` (Create/Release/Refund/Cancel verified on 7-field datum; payouts land on base addresses) |
| **Frontend** | ✅ Done | React 19 + Vite + Tailwind v4 tokens; workspace shell (sidebar Overview / My escrows / Transaction journal / Create), Overview metrics, in-row actions, chain Journal, Cardanoscan links, lucide/sonner/Radix; CIP-30 + Live mirror mode |
| **BFF (Fastify)** | ✅ Done | REST + WS journal; tx builders (create/release/refund/cancel), two-party cancel hand-off (persisted), decoded chain journal with redeemer classification, `/live/*` demo mode |
| **`just frontend`** | ✅ Done | Single-command dev (concurrent vite + tsx backend) |
| **`.env.example`** | ✅ Verified | Root + off-chain templates complete (network, chain keys, LIVE_MODE, mnemonics) |
| **Git** | ✅ Local | `6b2be4d` on `main` (feat `f4599eb` + style `6b2be4d`, 2 ahead of `2401023`); remote `https://github.com/guillermoemanuel/journalescrow` — **push, then take the submission SHA after your last commit** |
| **Deploy configs** | ✅ Prepared | `render.yaml` (BFF, aiken-in-build, secrets sync:false) + `vercel.json` (frontend, /api rewrites); awaiting user's manual deploy |
| **Pitch PDF** | 👤 User-owned | 8 slides + 3-min demo video, business model + profitability (due 15 Dec 18:00 UTC) — user builds it in their own tooling |
| **README** | ✅ Updated | Addresses, verified txs, commands, `.env.example`, two-party cancel flow |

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

1. ~~**`.env.example` verification**~~ ✅ — root + off-chain templates confirmed complete.
2. **Deploy (manual, configs ready)** — user: Render Blueprint (set `MNEMONIC`, `BENEFICIARY_MNEMONIC`, `DEMETER_API_KEY`) → paste Render URL into `vercel.json` `destination` → Vercel import. **Required for submission (13 Dec 18:00 UTC).**
3. **Pitch** (👤 user-owned) — 8-slide deck + 3-min demo video showing profitability (due 15 Dec 18:00 UTC).
4. **Submission** — final commit SHA (run `git rev-parse HEAD` **after** the last commit — pitch PDF / vercel.json URL edits) + repo URL + hosted frontend before **13 Dec 18:00 UTC**.
5. **Live e2e (optional)** — two Lace accounts on Preprod: request cancel from A, badge + approve from B (needs a 2nd CIP-30 account funded from the faucet).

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

*Last updated: 2026-12-12 (workspace restyle entry; frontend stack + Git rows refreshed)*
*Next review: after deploy (Vercel + Render) and pitch delivery*