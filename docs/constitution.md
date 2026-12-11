# Constitution — Journal Escrows (Zovicode)

> Immutable principles governing this project. Any change requires explicit
> human approval and an ADR entry in `docs/adr/`.

## 1. Purpose

Build **Journal Escrows** — a non-custodial, conditional escrow protocol on
Cardano (Preprod for the hackathon, Mainnet thereafter) — that wins the
**Cardano DevX Hackathon 2026** (Always True / IOG) and ships to production.

## 2. Non-Negotiable Rules (Hackathon Compliance)

| Rule | Source | Enforcement |
|------|--------|-------------|
| First Git commit = `cardano-init` scaffold | Hackathon Terms §4 | Git history immutable |
| Uses `contracts-library` (on-chain + off-chain) | Hackathon Terms §4 | `aiken.toml` + `package.json` deps |
| `just build` passes | Hackathon Terms §4 | CI gate |
| `just test` passes (incl. devnet e2e) | Hackathon Terms §4 | CI gate (`CARDANO_INIT_REQUIRE_DEVNET=1` on Linux) |
| Validators deployed to Preprod, addresses in README | Hackathon Terms §4 | Pre-deploy checklist |
| Frontend runs against Preprod with single command (`just frontend`) | Hackathon Terms §4 | `Justfile` target |
| `.env.example` with provider key, no secrets committed | Hackathon Terms §4 | `.gitignore` + template |
| Pitch PDF shows profitability | Hackathon Terms §4 | `pitch/journal-escrows-pitch.pdf` |
| No reviewer-manipulation artifacts in repo | Hackathon Terms §5 | Code review gate |
| Only new functionality judged | Hackathon Terms §6 | `spec/0001-protocol-spec.md` scope |

## 3. Architecture Principles

1. **On-chain is the source of truth** — All value moves through validators.
   Off-chain code only builds transactions; it never holds funds.
2. **ContractsLibrary composition over invention** — Use `authorization`,
   `common`, and shipped contracts (vesting, settings, smart-wallet) where
   they fit. New validator code is the *only* judged novelty.
3. **Plutus-v3 interval time model** — `deadlineMs` (POSIX ms) + transaction
   `validity_range` (interval). No slot-based `invalidBefore`/`invalidHereafter`.
4. **Pluggable `Credential` (key | script)** — Validators accept
   `VerificationKey` or `Script` credentials for initiator/beneficiary,
   enabling future multisig/DAO/smart-wallet composition without validator changes.
5. **No custodial off-chain state** — Journal is reconstructed by replaying
   the chain (UTxOs at the escrow script address). No database in MVP.
6. **Security-first, audit-ready** — Every validator branch has unit tests,
   property-test coverage goals, and explicit invariants (INV-1..5).
7. **Deterministic builds** — `aiken.lock`, `package-lock.json` committed.
   CI reproduces exact artifacts.

## 4. Development Workflow (SDD Gates)

| Gate | Artifact | Approval |
|------|----------|----------|
| Spec | `spec/NNNN-*.md` (EARS) | Human ✅ before code |
| Plan | `spec/NNNN-*/plan.md` | Human ✅ before code |
| Tasks | `spec/NNNN-*/tasks.md` | Human ✅ before code |
| Implement | `packages/*`, `apps/*` | `just test` green |
| Review | Code + tests | Security reviewer ✅ |
| Deploy | Preprod addresses + README | Human ✅ |

**No code lands without its spec approved.** Spike investigations (`spec/spikes/*`)
are the only exception — they produce evidence, not production code.

## 5. Quality Standards

- **TypeScript strict mode** — Zero `any`, explicit generics.
- **Aiken warnings = errors** — `aiken check` clean.
- **Test pyramid** — Unit (fast) → Property (thorough) → Integration (devnet).
- **Invariants tested** — INV-1..5 each have at least one negative test.
- **Execution units tracked** — Budget-aware validator sizing.

## 6. Security Posture

- **No `any` in validator-adjacent code** — Credential handling is typed.
- **Fee calculation on-chain** — `fee = floor(value * feeBps / 10000)` inside validator.
- **No mint/burn in terminal branches** — Enforced by `expect assets.is_zero(mint)`.
- **Datum domain checks first** — Out-of-domain = unspendable, not drainable.
- **Branch exclusivity** — Each redeemer constructor is a disjoint code path.

## 7. Hackathon-Specific Guardrails

- **Deadline awareness** — All work scoped to finish before 13 Dec 18:00 UTC.
- **Pitch prepared early** — Business model, TAM, fee sink, Mainnet path.
- **Video demo scripted** — 3–5 min: problem → architecture → live Preprod demo → security → ask.
- **README completeness** — Team, overview, commands, addresses, `.env.example`, security notes, profitability blurb.

## 8. Amendment Process

Any change to this Constitution requires:
1. An ADR in `docs/adr/NNNN-constitution-amendment.md`
2. Explicit human approval (recorded in `MEMORY.md`)
3. No silent edits — Git history shows the amendment.

---

*This Constitution is the supreme law of the repository. Code, specs, and
processes derive authority from it.*