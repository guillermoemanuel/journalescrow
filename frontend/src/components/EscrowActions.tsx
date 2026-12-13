import { useWallet } from "../context/WalletContext";
import { enterpriseAddressFromKeyHash, shortAddress } from "../lib/cardano";
import { ROLE_LABEL, type EscrowSummary, type Permission } from "../lib/roles";
import { explorerTx } from "../lib/explorer";
import { useEscrowActions, type ActionType } from "../hooks/useEscrowActions";

interface EscrowActionsProps {
  escrow: EscrowSummary;
  onBack: () => void;
}

const PAST: Record<ActionType, string> = {
  release: "released",
  refund: "refunded",
  cancel: "cancelled",
};

export function EscrowActions({ escrow, onBack }: EscrowActionsProps) {
  const { networkId } = useWallet();
  const {
    action,
    status,
    txHash,
    error,
    notice,
    busy,
    perms,
    sameWallet,
    pendingMine,
    pendingFromOther,
    handleAction,
    withdrawRequest,
  } = useEscrowActions(escrow);

  const net = networkId ?? 0;
  // Prefer the on-chain payout address (full base address — where the funds
  // actually land); fall back to the derived enterprise form for old datums.
  const initiatorAddr =
    escrow.initiatorPayout ?? enterpriseAddressFromKeyHash(escrow.initiatorHash, net);
  const beneficiaryAddr =
    escrow.beneficiaryPayout ?? enterpriseAddressFromKeyHash(escrow.beneficiaryHash, net);

  if (status === "success") {
    return (
      <div className="max-w-lg mx-auto text-center py-12">
        <div className="text-5xl mb-4">
          {action === "release" ? "🚀" : action === "refund" ? "💰" : "🤝"}
        </div>
        <h2 className="text-2xl font-bold mb-2 capitalize">{action} Complete!</h2>
        <p className="text-[var(--secondary-foreground)] mb-4">
          Your escrow has been {action ? PAST[action] : "updated"} on-chain.
        </p>
        <p className="text-sm font-mono bg-[var(--muted)] p-3 rounded mb-3 break-all">{txHash}</p>
        <a
          className="text-sm underline text-[var(--primary)] mb-6 inline-block"
          href={explorerTx(txHash)}
          target="_blank"
          rel="noreferrer"
        >
          View on Cardanoscan ↗
        </a>
        <br />
        <button onClick={onBack} className="btn btn-primary">
          Back to Dashboard
        </button>
      </div>
    );
  }

  const renderAction = (type: ActionType, perm: Permission, className: string, label: string) => (
    <div>
      <button
        onClick={() => handleAction(type)}
        disabled={busy || !perm.enabled}
        title={perm.reason ?? perm.note}
        className={`btn ${className} w-full justify-start disabled:opacity-40 disabled:cursor-not-allowed`}
      >
        {label}
      </button>
      {!perm.enabled && perm.reason && (
        <p className="text-xs text-[var(--muted-foreground)] mt-1 ml-1">{perm.reason}</p>
      )}
      {perm.enabled && perm.note && (
        <p className="text-xs text-warning/80 mt-1 ml-1">{perm.note}</p>
      )}
    </div>
  );

  return (
    <div className="max-w-lg mx-auto">
      <button onClick={onBack} className="text-sm text-[var(--primary)] mb-4">
        ← Back to Dashboard
      </button>

      <div className="card mb-6 space-y-1">
        <h3 className="font-semibold mb-2">Escrow Details</h3>
        <p className="text-sm text-[var(--secondary-foreground)]">
          <span className="text-[var(--muted-foreground)]">Tx:</span>{" "}
          <a
            className="font-mono underline"
            href={explorerTx(escrow.txHash)}
            target="_blank"
            rel="noreferrer"
          >
            {escrow.txHash.slice(0, 16)}... ↗
          </a>
        </p>
        <p className="text-sm text-[var(--secondary-foreground)]">
          <span className="text-[var(--muted-foreground)]">Output:</span> {escrow.index}
        </p>
        <p className="text-sm text-[var(--secondary-foreground)]">
          <span className="text-[var(--muted-foreground)]">Amount:</span>{" "}
          {(escrow.lovelace / 1_000_000).toFixed(2)} ADA
        </p>
        <p className="text-sm text-[var(--secondary-foreground)]">
          <span className="text-[var(--muted-foreground)]">Initiator:</span>{" "}
          <span className="font-mono">
            {initiatorAddr ? shortAddress(initiatorAddr, 12, 4) : "—"}
          </span>
        </p>
        <p className="text-sm text-[var(--secondary-foreground)]">
          <span className="text-[var(--muted-foreground)]">Beneficiary:</span>{" "}
          <span className="font-mono">
            {beneficiaryAddr ? shortAddress(beneficiaryAddr, 12, 4) : "—"}
          </span>
        </p>
        <p className="text-sm text-[var(--secondary-foreground)]">
          <span className="text-[var(--muted-foreground)]">Deadline:</span>{" "}
          {escrow.deadlineMs === null
            ? "—"
            : escrow.deadlineMs === 0
              ? "none"
              : new Date(escrow.deadlineMs).toLocaleString()}
        </p>
        <p className="text-sm pt-1">
          <span className="text-xs px-2 py-0.5 rounded-full border border-[var(--border)] bg-[var(--muted)]">
            {ROLE_LABEL[perms.role]}
          </span>
        </p>
      </div>

      <div className="space-y-3">
        {renderAction("release", perms.release, "btn-success", "🚀 Release to Beneficiary")}
        {renderAction(
          "refund",
          perms.refund,
          "btn-warning",
          "⏰ Refund to Initiator (after deadline)",
        )}
        {renderAction(
          "cancel",
          pendingMine
            ? {
                enabled: false,
                reason: "Cancel requested — waiting for the other party to approve.",
              }
            : pendingFromOther
              ? {
                  enabled: true,
                  note: "The other party already signed. Your signature completes the cancel.",
                }
              : sameWallet || !perms.cancel.enabled
                ? perms.cancel
                : {
                    enabled: true,
                    note: "Needs both signatures: the other party will be asked to approve.",
                  },
          "btn-danger",
          pendingFromOther
            ? "✍️ Approve cancel & submit"
            : sameWallet
              ? "🤝 Cancel (dual signature)"
              : "🤝 Request cancel",
        )}
        {pendingMine && (
          <button
            onClick={withdrawRequest}
            className="text-xs text-[var(--primary)] underline ml-1"
          >
            Withdraw cancel request
          </button>
        )}
      </div>

      {busy && (
        <div className="mt-4 p-3 rounded bg-[var(--muted)] text-center">
          <div className="animate-spin w-6 h-6 border-2 border-[var(--primary)] border-t-transparent rounded-full mx-auto mb-2" />
          <p className="text-sm text-[var(--secondary-foreground)]">
            Building {action} transaction...
          </p>
        </div>
      )}

      {notice && (
        <div className="mt-4 p-3 rounded bg-success/10 border border-success/30 text-success text-sm">
          {notice}
        </div>
      )}

      {status === "error" && (
        <div className="mt-4 p-3 rounded bg-destructive/10 border border-destructive/30 text-destructive text-sm">
          {error}
        </div>
      )}
    </div>
  );
}
