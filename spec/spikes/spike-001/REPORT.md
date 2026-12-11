# SPIKE-001 — ContractsLibrary API surface & composition

> Status: **DONE / GREEN** — 2026-12-10. Evidence below; conclusion feeds the
> `spec/0001-protocol-spec.md` update.

## Question

What does the current ContractsLibrary actually expose, and can the Journal
Escrow protocol compose it correctly (on-chain Aiken + off-chain MeshJS) without
inventing a fake API?

## Evidence

### Off-chain — `@contracts-library/meshjs@0.2.0` (npm `latest`/`next`/`beta` all = 0.2.0)
Installed in `spec/spikes/spike-001/`. Submodules shipped:

| Submodule | Provides |
|---|---|
| `authorization` (top-level) | `authorizationParts(credential, authorizer)` + `ScriptAuthorizer` — the pluggable credential→parts primitive shared by **every** CL contract. |
| `common` | `Credential`, `addressToData`, `option`, `ADA`, `nftNameFromRef`, `slotStart`, `nftNameOf`. |
| `vesting`, `settings`, `dao`, `smart_wallet`, `event_triggered`, `upgradeability`, `cip113` | Per-contract MeshJS `*Parts` builders (each returns `PartEntry[]` you feed to a Mesh `TxBuilder`). |
| `withdraw_zero` | withdraw-0 authorizing-script helpers. |

**Finding:** there is **no `escrow` builder** in the package. Escrow is a
*candidate* in the CL catalog, not a shipped contract. So Journal Escrow's Tx
builders (T1–T4) are **new off-chain code** in `off-chain/`, composed **on top
of** CL's `authorization` + `common` primitives (Credential, addressToData,
option) and Mesh `TxBuilder`. That is honest "use ContractsLibrary" — we reuse
the shared authorization/credential machinery rather than pretending an escrow
builder exists.

Peer deps: `@meshsdk/core ^2.0.0` + `@meshsdk/core-cst ^2.0.0` (already in the
scaffold's off-chain at `@meshsdk/core@2.0.1`).

### On-chain — `input-output-hk/contracts-library-aiken v0.2.0`
Added to `aiken-spike/aiken.toml` and **compiles as a dependency** ✅.
Shared helpers that are the composition surface:
- `contracts_library/authorization.ak` → `is_authorized(authorizer: Credential,
  extra_signatories: List<VerificationKeyHash>, withdrawals: Pairs<Credential,
  Lovelace>) -> Bool`.
  - `VerificationKey(hash)` → satisfied by `hash in extra_signatories`.
  - `Script(hash)` → satisfied by a withdraw-0 for that credential.
- `contracts_library/withdraw_zero.ak` → `accept_registration` publish policy.

**Proof (this spike):** `validators/escrow_spike.ak` writes a 3-branch escrow
spend validator (Release / Refund / Cancel) where:
- `Release` and `Cancel` are gated by `authorization.is_authorized` (initiator,
  and initiator+beneficiary for Cancel).
- `Refund` is gated by a **Plutus-v3 interval time-lock**: `tx.validity_range
  |> interval.is_entirely_after(deadline_ms)`.

`aiken check` → **6/6 passed** (release ok / wrong-signer fail, refund
after-deadline ok / before-deadline fail, cancel co-signed ok / single-sign
fail). One benign warning: the `fee_sink` validator param is unused in the
spike (the real validator consumes it in the Release fee-output check).

## Key design corrections from the spike

1. **Time model is POSIX-ms intervals, not slots.** stdlib v4 `Transaction`
   exposes `validity_range: ValidityRange` (= `aiken.interval.Interval`), not
   the older `invalidBefore`/`invalidHereafter` slot fields. So the datum field
   is `deadline_ms: Int` (POSIX ms) and the Refund check is
   `validity_range |> interval.is_entirely_after(deadline_ms)`. This matches
   MeshJS's `validFrom`/`validUntil` (POSIX ms) used by the CL builders.

2. **Credentials are pluggable, not just key hashes.** Using `Credential`
   (`VerificationKey` or `Script`) for `initiator`/`beneficiary` means Journal
   Escrow composes with a plain key, a multisig, a DAO, or a smart wallet
   without changing the validator — the exact CL design goal. This is a strong
   *Innovation* + *Tools* story.

## Recommendation for the implementation phase

- **On-chain:** add `contracts-library-aiken v0.2.0` to `on-chain/aiken.toml`;
  write the real `escrow` validator reusing `authorization.is_authorized` for
  Release/Cancel and the interval time-lock for Refund (pattern proven here).
- **Off-chain:** keep the scaffold's MeshJS structure; write T1–T4 builders
  that (a) reuse CL `common`/`authorization` types where useful and (b) use
  Mesh `TxBuilder` + `spend.plutus(...)`/`output(...)` parts, setting
  `validFrom = deadline_ms` on refunds.
- Mark in README: escrow core is **new** (judged functionality); CL
  authorization/credential + cardano-init scaffolding are the designated tools
  used correctly.

## Artifacts

- `aiken-spike/aiken.toml`, `aiken-spike/validators/escrow_spike.ak` (repro:
  `aiken check`).
- `package.json` + `node_modules` in this folder (off-chain surface
  inspection; `node_modules/` is gitignored at repo root).
