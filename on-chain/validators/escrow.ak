//// Journal Escrow — on-chain spend validator (Plutus V3)
//// Composes ContractsLibrary authorization + Plutus-v3 interval time-lock.

use aiken/interval.{Interval, IntervalBound, IntervalBoundType}
use aiken/collection/list
use aiken/primitive/bytearray
use cardano/address.{Address, Credential, from_verification_key}
use cardano/assets.{from_asset, from_lovelace, lovelace_of}
use cardano/transaction.{NoDatum, Output, OutputReference, Transaction, placeholder}
use contracts_library/authorization.{is_authorized}

// --------------------------------- TYPES --------------------------------------

/// On-chain datum attached to the escrow UTxO.
pub type Terms {
  /// Who locked the value (pluggable: key or script credential).
  initiator: Credential,
  /// Who receives value on Release (pluggable: key or script credential).
  beneficiary: Credential,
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
    _input: OutputReference,
    tx: Transaction,
  ) {
    let Transaction {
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

    // No minting/burning allowed in any terminal branch.
    expect assets.is_zero(mint)

    when redeemer is {
      // -------- 1. RELEASE ----------------------------------------------------
      Release -> {
        // Authorization via ContractsLibrary (key or script credential).
        let auth_ok = is_authorized(terms.initiator, extra_signatories, withdrawals)
        // Fee calculation: sum of lovelace sent to fee_sink
        let fee_outputs = outputs |> list.filter(fn(o) { o.address == fee_sink })
        let fee = fee_outputs
          |> list.map(fn(o) { o.value |> lovelace_of })
          |> list.reduce(0, fn(acc, x) { acc + x })
        let total_lovelace = outputs
          |> list.map(fn(o) { o.value |> lovelace_of })
          |> list.reduce(0, fn(acc, x) { acc + x })
        let expected_fee = (total_lovelace * terms.fee_bps) / 10000
        let fee_ok = fee == expected_fee
        // Beneficiary receives net value
        let beneficiary_addr = addr_of(terms.beneficiary)
        let beneficiary_ok = outputs
          |> list.any(fn(o) {
            o.address == beneficiary_addr && (o.value |> lovelace_of) > 0
          })
        auth_ok && fee_ok && beneficiary_ok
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
        let single_output = list.length(outputs) == 1
        let initiator_addr = addr_of(terms.initiator)
        let to_initiator = when outputs |> list.head is {
          Some(o) -> o.address == initiator_addr
          None -> False
        }
        deadline_ok && time_ok && single_output && to_initiator
      }

      // -------- 3. CANCEL -----------------------------------------------------
      // Mutual unwind: both parties authorize; full value returns to initiator.
      Cancel -> {
        let auth_init = is_authorized(terms.initiator, extra_signatories, withdrawals)
        let auth_ben = is_authorized(terms.beneficiary, extra_signatories, withdrawals)
        let single_output = list.length(outputs) == 1
        let initiator_addr = addr_of(terms.initiator)
        let to_initiator = when outputs |> list.head is {
          Some(o) -> o.address == initiator_addr
          None -> False
        }
        auth_init && auth_ben && single_output && to_initiator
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

// --------------------------------- TESTS --------------------------------------

const test_key_a = #"000000000000000000000000000000000000000000000001"
const test_key_b = #"000000000000000000000000000000000000000000000002"
const test_fee_sink_key = #"000000000000000000000000000000000000000000000009"

const dummy_out_ref =
  OutputReference {
    transaction_id: #"0000000000000000000000000000000000000000000000000000000000000000",
    output_index: 0,
  }

fn mock_terms() -> Terms {
  Terms {
    initiator: Credential.VerificationKey(test_key_a),
    beneficiary: Credential.VerificationKey(test_key_b),
    deadline_ms: 1700000000000,
    fee_bps: 25, // 0.25%
    journal_ref: #"657363726f772d31",
  }
}

fn mock_fee_sink() -> Address {
  from_verification_key(test_fee_sink_key)
}

fn mock_terms_no_refund() -> Terms {
  let t = mock_terms()
  Terms { ..t, deadline_ms: 0 }
}

// Helper: build a transaction with given outputs, signers, and validity range.
fn build_tx(
  outputs: List<Output>,
  signers: List<ByteArray>,
  validity_range: Interval,
) -> Transaction {
  Transaction {
    ..placeholder,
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
