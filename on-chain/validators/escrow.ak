//// Journal Escrow — on-chain spend validator (Plutus V3)
//// Composes ContractsLibrary authorization + Plutus-v3 interval time-lock.

use aiken/interval.{Interval, IntervalBound, IntervalBoundType}
use aiken/collection/dict
use aiken/collection/list
use aiken/primitive/bytearray
use cardano/address.{Address, Credential, from_script, from_verification_key, with_delegation_key}
use cardano/assets.{Assets, AssetName, PolicyId, from_asset, from_lovelace}
use cardano/transaction.{
  Input,
  NoDatum,
  Output,
  OutputReference,
  Transaction,
  placeholder,
}
use contracts_library/authorization.{is_authorized}

// --------------------------------- TYPES --------------------------------------

/// On-chain datum attached to the escrow UTxO.
pub type Terms {
  /// Who locked the value (pluggable: key or script credential).
  initiator: Credential,
  /// Who receives value on Release (pluggable: key or script credential).
  beneficiary: Credential,
  /// Where the initiator is paid on Refund/Cancel. A full base address (stake
  /// included) so the funds land in the wallet the user actually sees, not just
  /// the payment-only (enterprise) form derived from the key hash.
  initiator_payout: Address,
  /// Where the beneficiary is paid on Release (full base address).
  beneficiary_payout: Address,
  /// Refund deadline in POSIX milliseconds; 0 disables the Refund branch.
  deadline_ms: Int,
  /// Protocol fee in basis points (0..=10000).
  fee_bps: Int,
  /// Off-chain traceability tag (<= 32 bytes).
  journal_ref: ByteArray,
}

/// Redeemer selecting the terminal branch.
pub type Action {
  Release
  Refund
  Cancel
}

// --------------------------------- VALIDATOR ----------------------------------

/// Single spend validator guarding the escrow UTxO.
/// Parameter: `fee_sink` — protocol treasury address that collects the fee on Release.
validator escrow(fee_sink: Address) {
  spend(
    datum_opt: Option<Terms>,
    redeemer: Action,
    own_ref: OutputReference,
    tx: Transaction,
  ) {
    let Transaction {
      inputs,
      outputs,
      extra_signatories,
      withdrawals,
      validity_range,
      mint,
      ..
    } = tx

    // Datum must be present and within domain.
    expect Some(terms) = datum_opt
    expect and {
      terms.fee_bps >= 0,
      terms.fee_bps <= 10000,
      terms.deadline_ms >= 0,
      bytearray.length(terms.journal_ref) <= 32,
    }

    // VR-5: No minting/burning allowed in any terminal branch.
    expect assets.is_zero(mint)

    // Resolve the escrow input being spent.
    expect Some(own_input) =
      list.find(inputs, fn(i: Input) { i.output_reference == own_ref })
    let own_payment_cred = own_input.output.address.payment_credential
    let escrow_value = own_input.output.value

    // Prevent double satisfaction by allowing only one escrow script input per tx.
    expect
      list.count(
        inputs,
        fn(i: Input) { i.output.address.payment_credential == own_payment_cred },
      ) == 1

    // VR-4 (Termination): No output may re-lock funds at the escrow script.
    expect
      list.all(
        outputs,
        fn(o: Output) { o.address.payment_credential != own_payment_cred },
      )

    when redeemer is {
      // -------- 1. RELEASE ----------------------------------------------------
      Release -> {
        // Authorization via ContractsLibrary (key or script credential).
        let auth_ok = is_authorized(terms.initiator, extra_signatories, withdrawals)
        // Fee = floor(value * feeBps / 10000), computed per asset over the value
        // this transaction actually consumes — so the payer's change output can
        // never skew the denominator.
        let expected_fee = scale_by(escrow_value, terms.fee_bps)
        // Prevent a single output from counting as both beneficiary and fee_sink
        // when a non-zero fee is owed.
        expect fee_sink != terms.beneficiary_payout || assets.is_zero(expected_fee)
        // The fee sink must receive at least the computed fee. When the fee is
        // below the ledger's min-ADA floor the payer tops the output up, so we
        // check coverage rather than exact equality.
        let fee_ok = covers(total_to(outputs, fee_sink), expected_fee)
        // The beneficiary receives what is left: net = value - fee. Coverage
        // (>=) rather than equality: when the beneficiary also pays for the
        // transaction its change output lands on the same payout address.
        let expected_net = assets.difference(escrow_value, expected_fee)
        let net_ok = covers(total_to(outputs, terms.beneficiary_payout), expected_net)
        auth_ok && fee_ok && net_ok
      }

      // -------- 2. REFUND -----------------------------------------------------
      // Time-lock expired: full value returns to initiator.
      Refund -> {
        let deadline_ok = terms.deadline_ms > 0
        let time_ok = when validity_range.lower_bound is {
          IntervalBound {
            bound_type: IntervalBoundType.Finite(lower),
            is_inclusive: True,
          } -> lower >= terms.deadline_ms
          _ -> False
        }
        // Everything the escrow held must land back on the initiator's payout
        // address. Coverage (>=) rather than equality: the payer's change
        // output sits on that same base address when the initiator funds the
        // transaction fee, and must not be mistaken for a short payment.
        let full_ok = covers(
          total_to(outputs, terms.initiator_payout),
          escrow_value,
        )
        deadline_ok && time_ok && full_ok
      }

      // -------- 3. CANCEL -----------------------------------------------------
      // Mutual unwind: both parties authorize; full value returns to initiator.
      Cancel -> {
        let auth_init = is_authorized(terms.initiator, extra_signatories, withdrawals)
        let auth_ben = is_authorized(terms.beneficiary, extra_signatories, withdrawals)
        let full_ok = covers(
          total_to(outputs, terms.initiator_payout),
          escrow_value,
        )
        auth_init && auth_ben && full_ok
      }
    }
  }

  else(_) {
    fail
  }
}

// Build a payment-only Address from a Credential (no stake part).
fn addr_of(cred: Credential) -> Address {
  Address { payment_credential: cred, stake_credential: None }
}

/// Total value flowing to `addr` across `outputs`.
fn total_to(outputs: List<Output>, addr: Address) -> Assets {
  outputs
  |> list.filter(fn(o: Output) { o.address == addr })
  |> list.foldl(assets.zero, fn(o: Output, acc: Assets) { assets.merge(acc, o.value) })
}

/// Scale every asset of `value` by `bps` basis points, flooring per asset.
fn scale_by(value: Assets, bps: Int) -> Assets {
  value
  |> assets.policies()
  |> list.foldl(
    assets.zero,
    fn(policy: PolicyId, acc: Assets) {
      value
      |> assets.tokens(policy)
      |> dict.to_pairs()
      |> list.foldl(
        acc,
        fn(pair: Pair<AssetName, Int>, acc2: Assets) {
          let Pair(name, qty) = pair
          assets.merge(acc2, assets.from_asset(policy, name, (qty * bps) / 10000))
        },
      )
    },
  )
}

/// True when `have` holds at least `need` for every asset in `need`.
fn covers(have: Assets, need: Assets) -> Bool {
  need
  |> assets.policies()
  |> list.all(fn(policy: PolicyId) -> Bool {
    need
    |> assets.tokens(policy)
    |> dict.to_pairs()
    |> list.all(fn(pair: Pair<AssetName, Int>) -> Bool {
      let Pair(name, qty) = pair
      assets.quantity_of(have, policy, name) >= qty
    })
  })
}

// --------------------------------- TESTS --------------------------------------

const test_key_a = #"000000000000000000000000000000000000000000000001"
const test_key_b = #"000000000000000000000000000000000000000000000002"
const test_stake_key = #"000000000000000000000000000000000000000000000003"
const test_script_hash = #"11111111111111111111111111111111111111111111111111111111"
const test_auth_script = #"22222222222222222222222222222222222222222222222222222222"
const test_fee_sink_key = #"000000000000000000000000000000000000000000000009"
const test_policy = #"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"

const dummy_out_ref =
  OutputReference {
    transaction_id: #"0000000000000000000000000000000000000000000000000000000000000000",
    output_index: 0,
  }

const second_out_ref =
  OutputReference {
    transaction_id: #"0000000000000000000000000000000000000000000000000000000000000001",
    output_index: 0,
  }

fn mock_terms() -> Terms {
  Terms {
    initiator: Credential.VerificationKey(test_key_a),
    beneficiary: Credential.VerificationKey(test_key_b),
    initiator_payout: payout_initiator(),
    beneficiary_payout: payout_beneficiary(),
    deadline_ms: 1700000000000,
    fee_bps: 25, // 0.25%
    journal_ref: #"657363726f772d31",
  }
}

// Payout addresses used by the mocked terms. These are the same enterprise
// (payment-only) addresses the test outputs are built with, so `addr_of(...)` in
// each test equals the datum's payout address and the value checks still hold.
fn payout_initiator() -> Address {
  Address {
    payment_credential: Credential.VerificationKey(test_key_a),
    stake_credential: None,
  }
}

fn payout_beneficiary() -> Address {
  Address {
    payment_credential: Credential.VerificationKey(test_key_b),
    stake_credential: None,
  }
}

fn mock_fee_sink() -> Address {
  from_verification_key(test_fee_sink_key)
}

fn mock_script_address() -> Address {
  from_script(test_script_hash)
}

fn mock_terms_no_refund() -> Terms {
  let t = mock_terms()
  Terms { ..t, deadline_ms: 0 }
}

// The escrow UTxO the mocked transaction consumes. Plutus v3 resolves inputs,
// so every branch can read the exact value being released (10 ADA, matching
// the amounts used across these tests).
fn mock_escrow_input(out_ref: OutputReference, value: Assets) -> Input {
  Input {
    output_reference: out_ref,
    output: Output {
      address: mock_script_address(),
      value,
      datum: NoDatum,
      reference_script: None,
    },
  }
}

// Helper: build a transaction with given outputs, signers, and validity range.
fn build_tx(
  outputs: List<Output>,
  signers: List<ByteArray>,
  validity_range: Interval,
) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [mock_escrow_input(dummy_out_ref, from_lovelace(10_000_000))],
    outputs,
    validity_range,
    extra_signatories: signers,
  }
}

// RELEASE tests
test success_release() {
  let total = 10_000_000
  let fee = (total * 25) / 10000 // 25_000
  let net = total - fee // 9_975_000

  let beneficiary_addr = addr_of(Credential.VerificationKey(test_key_b))
  let fee_sink_addr = mock_fee_sink()

  let outputs = [
    // net to beneficiary
    Output {
      address: beneficiary_addr,
      value: from_lovelace(net),
      datum: NoDatum,
      reference_script: None,
    },
    // fee to fee_sink
    Output {
      address: fee_sink_addr,
      value: from_lovelace(fee),
      datum: NoDatum,
      reference_script: None,
    },
  ]

  let tx = build_tx(outputs, [test_key_a], interval.after(0))
  escrow.spend(mock_fee_sink(), Some(mock_terms()), Release, dummy_out_ref, tx)
}

// The payout address carries a stake credential (base address). The net must
// land on that exact base address, proving Option B: funds reach the wallet's
// displayed (base) address, not just the payment-only form of the key.
test success_release_base_payout() {
  let total = 10_000_000
  let fee = (total * 25) / 10000 // 25_000
  let net = total - fee          // 9_975_000

  let ben_base = with_delegation_key(from_verification_key(test_key_b), test_stake_key)
  let terms = Terms { ..mock_terms(), beneficiary_payout: ben_base }

  let outputs = [
    Output {
      address: ben_base,
      value: from_lovelace(net),
      datum: NoDatum,
      reference_script: None,
    },
    Output {
      address: mock_fee_sink(),
      value: from_lovelace(fee),
      datum: NoDatum,
      reference_script: None,
    },
  ]

  let tx = build_tx(outputs, [test_key_a], interval.after(0))
  escrow.spend(mock_fee_sink(), Some(terms), Release, dummy_out_ref, tx)
}

test fail_release_wrong_signer() fail {
  let tx = build_tx([], [test_key_b], interval.after(0))
  escrow.spend(mock_fee_sink(), Some(mock_terms()), Release, dummy_out_ref, tx)
}

test fail_release_fee_mismatch() fail {
  let total = 10_000_000
  let fee = (total * 25) / 10000 + 1 // wrong fee (off by 1)
  let net = total - fee

  let outputs = [
    Output {
      address: addr_of(Credential.VerificationKey(test_key_b)),
      value: from_lovelace(net),
      datum: NoDatum,
      reference_script: None,
    },
    Output {
      address: mock_fee_sink(),
      value: from_lovelace(fee),
      datum: NoDatum,
      reference_script: None,
    },
  ]

  let tx = build_tx(outputs, [test_key_a], interval.after(0))
  escrow.spend(mock_fee_sink(), Some(mock_terms()), Release, dummy_out_ref, tx)
}

// REFUND tests
test success_refund_after_deadline() {
  let total = 10_000_000
  let outputs = [
    Output {
      address: addr_of(Credential.VerificationKey(test_key_a)),
      value: from_lovelace(total),
      datum: NoDatum,
      reference_script: None,
    },
  ]
  // validity_range starts at deadline_ms (inclusive)
  let tx = build_tx(outputs, [], interval.after(1700000000000))
  escrow.spend(mock_fee_sink(), Some(mock_terms()), Refund, dummy_out_ref, tx)
}

test fail_refund_before_deadline() fail {
  let total = 10_000_000
  let outputs = [
    Output {
      address: addr_of(Credential.VerificationKey(test_key_a)),
      value: from_lovelace(total),
      datum: NoDatum,
      reference_script: None,
    },
  ]
  // validity_range ends before deadline
  let tx = build_tx(outputs, [], interval.before(1699999999999))
  escrow.spend(mock_fee_sink(), Some(mock_terms()), Refund, dummy_out_ref, tx)
}

test fail_refund_disabled() fail {
  let total = 10_000_000
  let outputs = [
    Output {
      address: addr_of(Credential.VerificationKey(test_key_a)),
      value: from_lovelace(total),
      datum: NoDatum,
      reference_script: None,
    },
  ]
  let tx = build_tx(outputs, [], interval.after(1700000000000))
  escrow.spend(mock_fee_sink(), Some(mock_terms_no_refund()), Refund, dummy_out_ref, tx)
}

// CANCEL tests
test success_cancel_co_signed() {
  let total = 10_000_000
  let outputs = [
    Output {
      address: addr_of(Credential.VerificationKey(test_key_a)),
      value: from_lovelace(total),
      datum: NoDatum,
      reference_script: None,
    },
  ]
  let tx = build_tx(outputs, [test_key_a, test_key_b], interval.after(0))
  escrow.spend(mock_fee_sink(), Some(mock_terms()), Cancel, dummy_out_ref, tx)
}

test fail_cancel_single_sign() fail {
  let total = 10_000_000
  let outputs = [
    Output {
      address: addr_of(Credential.VerificationKey(test_key_a)),
      value: from_lovelace(total),
      datum: NoDatum,
      reference_script: None,
    },
  ]
  let tx = build_tx(outputs, [test_key_a], interval.after(0))
  escrow.spend(mock_fee_sink(), Some(mock_terms()), Cancel, dummy_out_ref, tx)
}

// Domain / invariants
test fail_datum_out_of_domain_fee_bps_too_high() fail {
  let bad_terms = Terms { ..mock_terms(), fee_bps: 10001 }
  let tx = build_tx([], [test_key_a], interval.after(0))
  escrow.spend(mock_fee_sink(), Some(bad_terms), Release, dummy_out_ref, tx)
}

test fail_mint_not_allowed() fail {
  let total = 10_000_000
  let outputs = [
    Output {
      address: addr_of(Credential.VerificationKey(test_key_a)),
      value: from_lovelace(total),
      datum: NoDatum,
      reference_script: None,
    },
  ]
  let tx = Transaction {
    ..build_tx(outputs, [test_key_a, test_key_b], interval.after(0)),
    mint: from_asset(#"00000000000000000000000000000000000000000000000000000000", #"42", 1),
  }
  escrow.spend(mock_fee_sink(), Some(mock_terms()), Cancel, dummy_out_ref, tx)
}

test success_release_script_initiator_withdraw_zero() {
  let total = 10_000_000
  let fee = (total * 25) / 10000
  let net = total - fee
  let script_cred = Credential.Script(test_auth_script)
  let terms = Terms { ..mock_terms(), initiator: script_cred }
  let outputs = [
    Output {
      address: addr_of(Credential.VerificationKey(test_key_b)),
      value: from_lovelace(net),
      datum: NoDatum,
      reference_script: None,
    },
    Output {
      address: mock_fee_sink(),
      value: from_lovelace(1_000_000), // topped up for min-ADA
      datum: NoDatum,
      reference_script: None,
    },
  ]
  let tx = Transaction {
    ..build_tx(outputs, [], interval.after(0)),
    withdrawals: [Pair(script_cred, 0)],
  }
  escrow.spend(mock_fee_sink(), Some(terms), Release, dummy_out_ref, tx)
}

test success_release_native_asset() {
  let ada = 5_000_000
  let tok = 1_000
  let fee_ada = (ada * 100) / 10000 // 50_000 (1%)
  let fee_tok = (tok * 100) / 10000 // 10
  let escrow_val =
    assets.merge(from_lovelace(ada), from_asset(test_policy, #"544f4b", tok))
  let net_val =
    assets.merge(
      from_lovelace(ada - fee_ada),
      from_asset(test_policy, #"544f4b", tok - fee_tok),
    )
  let fee_val =
    assets.merge(
      from_lovelace(1_500_000), // min-ADA top-up covers 50_000
      from_asset(test_policy, #"544f4b", fee_tok),
    )
  let outputs = [
    Output {
      address: addr_of(Credential.VerificationKey(test_key_b)),
      value: net_val,
      datum: NoDatum,
      reference_script: None,
    },
    Output {
      address: mock_fee_sink(),
      value: fee_val,
      datum: NoDatum,
      reference_script: None,
    },
  ]
  let terms = Terms { ..mock_terms(), fee_bps: 100 }
  let tx = Transaction {
    ..placeholder,
    inputs: [mock_escrow_input(dummy_out_ref, escrow_val)],
    outputs,
    extra_signatories: [test_key_a],
  }
  escrow.spend(mock_fee_sink(), Some(terms), Release, dummy_out_ref, tx)
}

test fail_double_satisfaction_two_escrow_inputs() fail {
  let outputs = [
    Output {
      address: addr_of(Credential.VerificationKey(test_key_a)),
      value: from_lovelace(10_000_000),
      datum: NoDatum,
      reference_script: None,
    },
  ]
  let tx = Transaction {
    ..placeholder,
    inputs: [
      mock_escrow_input(dummy_out_ref, from_lovelace(10_000_000)),
      mock_escrow_input(second_out_ref, from_lovelace(10_000_000)),
    ],
    outputs,
    validity_range: interval.after(1700000000000),
  }
  escrow.spend(mock_fee_sink(), Some(mock_terms()), Refund, dummy_out_ref, tx)
}

test fail_relock_output_at_script() fail {
  let outputs = [
    Output {
      address: addr_of(Credential.VerificationKey(test_key_a)),
      value: from_lovelace(10_000_000),
      datum: NoDatum,
      reference_script: None,
    },
    Output {
      address: mock_script_address(),
      value: from_lovelace(2_000_000),
      datum: NoDatum,
      reference_script: None,
    },
  ]
  let tx = build_tx(outputs, [test_key_a, test_key_b], interval.after(0))
  escrow.spend(mock_fee_sink(), Some(mock_terms()), Cancel, dummy_out_ref, tx)
}

test fail_refund_wrong_recipient() fail {
  let outputs = [
    Output {
      address: addr_of(Credential.VerificationKey(test_key_b)),
      value: from_lovelace(10_000_000),
      datum: NoDatum,
      reference_script: None,
    },
  ]
  let tx = build_tx(outputs, [], interval.after(1700000000000))
  escrow.spend(mock_fee_sink(), Some(mock_terms()), Refund, dummy_out_ref, tx)
}

test fail_cancel_wrong_recipient() fail {
  let outputs = [
    Output {
      address: addr_of(Credential.VerificationKey(test_key_b)),
      value: from_lovelace(10_000_000),
      datum: NoDatum,
      reference_script: None,
    },
  ]
  let tx = build_tx(outputs, [test_key_a, test_key_b], interval.after(0))
  escrow.spend(mock_fee_sink(), Some(mock_terms()), Cancel, dummy_out_ref, tx)
}

test fail_datum_negative_fee_bps() fail {
  let bad_terms = Terms { ..mock_terms(), fee_bps: -1 }
  let tx = build_tx([], [test_key_a], interval.after(0))
  escrow.spend(mock_fee_sink(), Some(bad_terms), Release, dummy_out_ref, tx)
}

test fail_datum_negative_deadline() fail {
  let bad_terms = Terms { ..mock_terms(), deadline_ms: -1 }
  let tx = build_tx([], [test_key_a], interval.after(0))
  escrow.spend(mock_fee_sink(), Some(bad_terms), Release, dummy_out_ref, tx)
}

test fail_datum_journal_ref_too_long() fail {
  let too_long =
    #"000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20" // 33 bytes
  let bad_terms = Terms { ..mock_terms(), journal_ref: too_long }
  let tx = build_tx([], [test_key_a], interval.after(0))
  escrow.spend(mock_fee_sink(), Some(bad_terms), Release, dummy_out_ref, tx)
}

test fail_release_fee_sink_same_as_beneficiary() fail {
  let total = 10_000_000
  let fee = (total * 25) / 10000
  let net = total - fee
  let ben_addr = addr_of(Credential.VerificationKey(test_key_b))
  let outputs = [
    Output {
      address: ben_addr,
      value: from_lovelace(net),
      datum: NoDatum,
      reference_script: None,
    },
  ]
  let tx = build_tx(outputs, [test_key_a], interval.after(0))
  escrow.spend(ben_addr, Some(mock_terms()), Release, dummy_out_ref, tx)
}
