use aiken/interval.{Interval, IntervalBound, IntervalBoundType}
use cardano/address.{Credential, from_verification_key}
use cardano/transaction.{OutputReference, Transaction, placeholder}
use contracts_library/authorization.{is_authorized}

// SPIKE-001 — proof that contracts-library-aiken composes into a Journal
// Escrow validator:
//   * `contracts_library.authorization.is_authorized` drives Release/Cancel.
//   * a Plutus-v3 interval time-lock (POSIX ms) drives Refund.
// No global assumptions about transaction shape; the branches compose.

pub type Terms {
  initiator: Credential,
  beneficiary: Credential,
  deadline_ms: Int,
  fee_bps: Int,
  journal_ref: ByteArray,
}

pub type Action {
  Release
  Refund
  Cancel
}

validator escrow_spike(fee_sink: address.Address) {
  spend(
    datum_opt: Option<Terms>,
    redeemer: Action,
    _input: OutputReference,
    tx: Transaction,
  ) {
    let Transaction { extra_signatories, withdrawals, validity_range, .. } = tx
    expect Some(terms) = datum_opt

    // Domain checks (keep invariants up front).
    expect and {
      terms.fee_bps >= 0,
      terms.fee_bps <= 10000,
      terms.deadline_ms >= 0,
    }

    when redeemer is {
      // 1. Release — happy path, authorized by the initiator via CL.
      Release ->
        is_authorized(terms.initiator, extra_signatories, withdrawals)

      // 2. Refund — time lock expired (requires deadline > 0).
      Refund -> and {
          terms.deadline_ms > 0,
          validity_range |> refund_time_ok(terms.deadline_ms),
        }

      // 3. Cancel — mutual unwind, authorized by BOTH via CL.
      Cancel -> and {
          is_authorized(terms.initiator, extra_signatories, withdrawals),
          is_authorized(terms.beneficiary, extra_signatories, withdrawals),
        }
    }
  }

  else(_) {
    fail
  }
}

/// True when the tx validity window starts at-or-after `since_ms` (i.e. it
/// cannot be submitted earlier). A finite lower bound `lower` means the tx is
/// valid from `lower` (inclusive) or `lower + 1` (exclusive), both >= since_ms.
fn refund_time_ok(range: interval.Interval, since_ms: Int) -> Bool {
  when range.lower_bound is {
    IntervalBound { bound_type: IntervalBoundType.Finite(lower), .. } ->
      lower >= since_ms
    _ -> False
  }
}

// --------------------------------- TESTS --------------------------------------

const test_key_a = #"000000000000000000000000000000000000000000000001"
const test_key_b = #"000000000000000000000000000000000000000000000002"

const mock_fee_sink = from_verification_key(#"000000000000000000000000000000000000000000000009")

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
    fee_bps: 25,
    journal_ref: #"657363726f772d31",
  }
}

test success_release_via_cl_auth() {
  let tx = Transaction { ..placeholder, extra_signatories: [test_key_a] }
  escrow_spike.spend(mock_fee_sink, Some(mock_terms()), Release, dummy_out_ref, tx)
}

test fail_release_wrong_signer() fail {
  let tx = Transaction { ..placeholder, extra_signatories: [test_key_b] }
  escrow_spike.spend(mock_fee_sink, Some(mock_terms()), Release, dummy_out_ref, tx)
}

test success_refund_after_deadline() {
  let tx = Transaction { ..placeholder, validity_range: interval.after(1700000000001) }
  escrow_spike.spend(mock_fee_sink, Some(mock_terms()), Refund, dummy_out_ref, tx)
}

test fail_refund_before_deadline() fail {
  let tx = Transaction { ..placeholder, validity_range: interval.before(1699999999999) }
  escrow_spike.spend(mock_fee_sink, Some(mock_terms()), Refund, dummy_out_ref, tx)
}

test success_cancel_co_signed() {
  let tx = Transaction { ..placeholder, extra_signatories: [test_key_a, test_key_b] }
  escrow_spike.spend(mock_fee_sink, Some(mock_terms()), Cancel, dummy_out_ref, tx)
}

test fail_cancel_single_sign() fail {
  let tx = Transaction { ..placeholder, extra_signatories: [test_key_a] }
  escrow_spike.spend(mock_fee_sink, Some(mock_terms()), Cancel, dummy_out_ref, tx)
}
