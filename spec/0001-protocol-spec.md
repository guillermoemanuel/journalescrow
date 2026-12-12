# 0001 — Journal Escrow Protocol Specification (v1 draft)

> **Status:** DRAFT — pending approval before any `backend/` / `frontend/` code is generated.
> The gift-card worked example shipped by `cardano-init` (`spec/giftcard.md`,
> `on-chain/validators/giftcard.ak`, `off-chain/src/contract*.ts`) is **retired**
> by this protocol and will be replaced in a follow-up change (SDD gating rule).

## 1. Context

**Journal Escrow** is a non-custodial conditional-escrow protocol for Cardano
(preprod in this hackathon). An **initiator** locks value at a script address
guarded by an Aiken spend validator; the value moves **only** through three
explicit, on-chain-gated branches — *Release*, *Refund*, *Cancel* — and every
transition is recorded as an auditable **journal entry** by the off-chain BFF.

### Goals

- Zero custody of funds: value is always either in a party's wallet or at the
  validator's script address, never in an operator-controlled account.
- Every state transition is **deterministic and time-bounded** on-chain.
- A protocol fee (basis points, charged on Release) funds sustainable
  operation; the fee sink is a fixed validator parameter (auditable).
- The off-chain BFF maintains a live, replayable journal (no external DB in
  MVP) that powers the real-time dashboard.

### Actors

| Actor | Role |
|---|---|
| **Initiator** | Locks value, may Release (approve delivery) or receive Refund/Cancel value. |
| **Beneficiary** | Receives value on Release; co-signs Cancel. |
| **Protocol** | Fixed fee sink address (validator parameter) collecting fee on Release. |
| **Journal (BFF)** | Watches the chain, emits journal entries, serves REST + WebSocket to the dashboard. |
| **Arbitrator** | *(Extension, out of MVP scope)* dispute resolver, see §9. |

### Assets

- Escrows may lock **lovelace and/or native tokens** (any assets expressible in
  a UTxO value). No protocol-native token minting in the MVP.
- **Journal entries** are off-chain records derived from on-chain transitions;
  they carry no value themselves.

## 2. On-chain data model

### 2.1 Validator `escrow` (spend) — new, protocol-owned

Parameters (fixed per deployment, baked into the script):

```
feeSink: Address        # protocol treasury that receives the fee on Release
```

Inline datum `Terms`:

```
Terms {
  initiator          : Credential,   # pluggable CL credential (key or script)
  beneficiary        : Credential,   # pluggable CL credential (key or script)
  initiator_payout   : Address,      # full base address paid on Refund/Cancel
  beneficiary_payout : Address,      # full base address paid on Release
  deadline_ms        : Int,          # refund time-lock in POSIX ms; 0 disables Refund
  feeBps             : Int,          # protocol fee in basis points, domain 0..=10000
  journalRef         : ByteArray     # off-chain traceability tag, size <= 32 bytes
}
```

> The `*_payout` fields are **full base addresses** (payment + stake
> credentials), not derived from the `Credential` hashes: the value must land in
> the wallet address the user actually displays, not in a payment-only
> (enterprise) form of the same key. Their payment credential must equal the
> corresponding `Credential` (enforced off-chain at create time).

> SPIKE-001 finding: credentials use the ContractsLibrary `Credential`
> (`VerificationKey | Script`), so the protocol composes with plain keys,
> multisig, DAOs or smart wallets without validator changes. The time model is
> Plutus-v3 intervals: `deadline_ms` is **POSIX ms** and bounds the spending
> transaction's `validity_range` (see VR-2), matching MeshJS `validFrom`.

Redeemer `Action`:

```
Release   # con 0
Refund    # con 1
Cancel    # con 2
```

### 2.2 Validator rules (VR)

**Datums out of domain are unspendable** (top of every branch, checked first):
`feeBps in 0..=10000`, `deadline_ms >= 0`, `journalRef.size <= 32`.

- **VR-1 (Release).** The transaction must:
  - carry the `escrow.spend` redeemer with constructor `Release`;
  - have `initiator` among the redeemer's required signers;
  - produce outputs to `beneficiary_payout` holding **at least** the *net value*
    (`net = value − fee`, per-asset `fee = floor(value * feeBps / 10000)`) and to
    `feeSink` holding **at least** `fee` (coverage, not exact equality: the
    payer's change may merge into a payout output when it sits on the same
    address, and a sub-min-ADA fee output may be topped up).
  - The beneficiary does **not** sign Release; the initiator approves delivery.
- **VR-2 (Refund).** Only if `deadline_ms > 0` and the transaction's
  `validity_range` is entirely after `deadline_ms` (Plutus-v3 interval: the tx
  cannot be submitted before the deadline). No witness requirement. Outputs to
  `initiator_payout` must cover the full escrow value (the payer's change output
  may sit on that same address).
- **VR-3 (Cancel).** The redeemer's required signers must contain **both**
  `initiator` and `beneficiary`. Outputs to `initiator_payout` must cover the
  full escrow value.
- **VR-4 (Termination).** No transaction may produce a new output at the
  `escrow` script address (a terminal branch never re-locks).
- **VR-5 (No minting/burning).** Transactions spending the escrow UTxO must not
  mint or burn.

## 3. Transactions

### T1 — Create (off-chain only; no validator)

| | |
|---|---|
| Inputs | Funding UTxOs of the initiator. |
| Outputs | One UTxO at `escrow(feeSink)` holding `amount`, inline datum `Terms`. |
| Signers | Initiator (pays fees). |

Off-chain pre-validation (builder enforces): `feeBps in 0..=10000`,
`journalRef` size, `initiator != beneficiary`.

### T2 — Release

| | |
|---|---|
| Inputs | The escrow UTxO. |
| Redeemer | `Release`. |
| Outputs | `net` to `beneficiary_payout` + `fee` to `feeSink`. |
| Signers | Initiator. |

### T3 — Refund

| | |
|---|---|
| Inputs | The escrow UTxO. |
| Redeemer | `Refund`, with `validFrom = deadline_ms` (tx validity window starts at the deadline). |
| Outputs | Full value to `initiator_payout`. |
| Signers | (any party or the protocol may submit; no witness required.) |

### T4 — Cancel

| | |
|---|---|
| Inputs | The escrow UTxO. |
| Redeemer | `Cancel`. |
| Outputs | Full value to `initiator_payout`. |
| Signers | Initiator **and** beneficiary. |

## 4. Functional requirements (EARS)

| ID | Requirement |
|---|---|
| **FR-1** | When the initiator requests an escrow creation with terms `T` and value `V`, the system shall build a transaction producing one UTxO at the `escrow` script address holding `V` with inline datum `T`, and reject (off-chain) terms outside §2.2 domains. |
| **FR-2** | When the initiator requests a release of escrow `E`, the system shall build a transaction with redeemer `Release`, a net-value output to `beneficiary_payout` and a fee output covering the fee to the `feeSink`, signed by the initiator. |
| **FR-3** | When a refund is requested for escrow `E` with `deadline_ms > 0`, the system shall build a transaction with redeemer `Refund` and `validFrom = deadline_ms`, producing the full value to `initiator_payout`. |
| **FR-4** | When both parties request cancellation of escrow `E`, the system shall build a transaction with redeemer `Cancel` carrying both signatures, producing the full value to `initiator_payout`. |
| **FR-5** | While the BFF is running, it shall poll the preprod provider (Blockfrost/Koios-compatible, key from `.env`) for UTxOs at the `escrow` script address and for the spend transactions of known escrows, and shall emit one **journal entry** per transition: `{ escrowId, action, slot, txHash, value, fee, initiator, beneficiary }`, where `escrowId = createTxHash:outputIndex`. |
| **FR-6** | The BFF shall serve journal entries and escrow states over REST (`GET /api/escrows`, `GET /api/escrows/:id`, `GET /api/journal`) and push new entries over a WebSocket channel (`ws /journal`). |
| **FR-7** | While the dashboard is open, it shall display, per escrow: current state (Locked / Released / Refunded / Cancelled / Expired), the value timeline, fee, parties, slots, and a link to the transaction on a Cardano explorer. |
| **FR-8** | Where the provider key in `.env` is missing, the dashboard shall remain readable (journal from BFF memory where available) and the BFF shall log a warning; no crash. |

## 5. Non-functional requirements (EARS)

| ID | Requirement |
|---|---|
| **NFR-1** | The validators shall be deterministic; `just build` and `just test` shall pass, including `aiken check` unit **and property** tests covering every VR branch (happy, out-of-domain datum, wrong signer, wrong fee, early refund, double-branch). |
| **NFR-2** | The frontend shall run against **preprod** with a single command documented in the README (`just frontend`), a committed `.env.example`, and an externally provided provider key. |
| **NFR-3** | The BFF shall require no external database in the MVP: the journal is kept in memory and is replayable by re-scanning the chain for the script address. |
| **NFR-4** | No secret shall be committed; `.env.example` documents every variable (`PROVIDER_KEY`, `CARDANO_NETWORK=preprod`, ports). |
| **NFR-5** | The off-chain builders for T1–T4 shall be importable by both the Node BFF and the browser frontend (framework-agnostic, per the off-chain component contract). |

## 6. Invariants (security)

- **INV-1 Value preservation.** In every terminal transaction, outputs addressed
  to protocol participants sum to the consumed value (fee is part of the split,
  never a side-stream). The ledger enforces balance; VR-4/VR-5 remove the
  re-lock and mint vectors.
- **INV-2 Branch exclusivity.** An escrow UTxO is consumed at most once (ledger
  property) and each transaction carries exactly one `Action`.
- **INV-3 Time bound.** Refund is impossible before `deadline_ms`: the tx's
  `validity_range` must be entirely after `deadline_ms` and the ledger enforces
  it as a submission lower bound. `deadline_ms = 0` disables the branch (only
  Release/Cancel can close such escrows).
- **INV-4 Fee bound.** `fee = floor(value * feeBps / 10000)` with `feeBps <= 10000`
  (checked on spend, so an out-of-domain datum is unspendable rather than
  drainable).
- **INV-5 No self-service drain.** Release pays the *beneficiary* only; the
  *initiator* only signs. An attacker without the initiator key cannot move
  value anywhere.

## 7. Journal data model (off-chain)

```ts
type JournalEntry = {
  escrowId: string;        // `${createTxHash}:${outputIndex}`
  action: "created" | "released" | "refunded" | "cancelled";
  slot: number;
  txHash: string;
  value: Assets;          // lovelace + native tokens
  fee?: Assets;           // present on released
  initiator: Credential;  // { kind: "key" | "script", hash }
  beneficiary: Credential;
  deadlineMs: number;     // 0 = refund disabled (POSIX ms)
  journalRef: string;
};
```

## 8. ContractsLibrary mapping (composition — verified by SPIKE-001)

- **Core `escrow` validator is new protocol code** — escrow is a *candidate*
  (not a shipped contract) in the ContractsLibrary catalog. This is the
  "new functionality" the judges evaluate.
- **Verified composition (SPIKE-001, 6/6 green)** against current releases
  (`@contracts-library/meshjs@0.2.0`, `contracts-library-aiken v0.2.0`):
  - On-chain: `contracts_library/authorization.is_authorized` drives **Release**
    (initiator) and **Cancel** (initiator + beneficiary) — pluggable
    `Credential` (key or script). Refund uses the Plutus-v3 `validity_range`
    interval time-lock. A scratch validator composed exactly this way passes
    `aiken check`.
  - Off-chain: T1–T4 are **new MeshJS builders** that reuse CL `common`
    (`Credential`, `addressToData`, `option`) and `authorization`
    (`authorizationParts` / `ScriptAuthorizer`) plus Mesh `TxBuilder`.
- **Optional deeper composition (post-MVP, if time permits):** the CL
  *Smart wallet* and *Settings* building blocks (documented in SPIKE-003).
- README security section cites CL specs + formal-proof references where the
  composed primitives are used.

## 9. Out of scope (MVP) / extensions

- **Arbitration flow** (`Dispute` + adjudicator resolution) — SPIKE-003; datum
  `arbitrator` datum field is deliberately absent in v1.
- Partial releases; multi-milestone escrows; RWA-specific metadata.
- Persistent journal (DB) — chain replay covers it.

## 10. Open spikes

| ID | Question | Exit criteria |
|---|---|---|
| SPIKE-001 | Current ContractsLibrary API surface (Aiken predicates + MeshJS builders, npm `@next`). | **DONE** — see `spec/spikes/spike-001/REPORT.md`; `is_authorized` + `Credential` composed, 6/6 green. |
| SPIKE-002 | Preprod provider streaming vs. polling for FR-5 (Blockfrost/Koios preprod). | Journal latency measurement + chosen strategy in `backend/`. |
| SPIKE-003 | Arbitration extension (optional, post-MVP). | Spec delta + validator test, if time permits. |
| SPIKE-004 | Devnet e2e on Windows (Yaci DevKit is macOS/Linux only; WSL2 or CI-Linux). | `just test` with a *live* devnet green on one team machine; CI green on Linux. |
