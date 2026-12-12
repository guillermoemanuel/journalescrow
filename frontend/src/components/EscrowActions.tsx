import { useCallback, useEffect, useMemo, useState } from "react";
import { useWallet } from "../context/WalletContext";
import { enterpriseAddressFromKeyHash, shortAddress } from "../lib/cardano";
import { ROLE_LABEL, getPermissions, resolveRole, type EscrowSummary, type Permission } from "../lib/roles";

type ActionType = "release" | "refund" | "cancel";

interface EscrowActionsProps {
  escrow: EscrowSummary;
  onBack: () => void;
  wallet: any;
}

type PendingCancel = { txHash: string; tx: string; witnessSet: string; requestedByHash: string };

const PAST: Record<ActionType, string> = { release: "released", refund: "refunded", cancel: "cancelled" };

export function EscrowActions({ escrow, onBack, wallet }: EscrowActionsProps) {
  const { ownedKeyHashes, networkId } = useWallet();
  const [action, setAction] = useState<ActionType | null>(null);
  const [status, setStatus] = useState<"idle" | "building" | "success" | "error">("idle");
  const [txHash, setTxHash] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState<PendingCancel | null>(null);
  const [notice, setNotice] = useState("");

  // Cancel requests parked by the other party (auto-refreshed).
  const loadPending = useCallback(async () => {
    try {
      const res = await fetch(`/api/escrows/cancel/pending?txHash=${escrow.txHash}`);
      const data = await res.json();
      setPending(data.pending ?? null);
    } catch {
      /* keep last known state */
    }
  }, [escrow.txHash]);

  useEffect(() => {
    loadPending();
    const id = setInterval(loadPending, 4000);
    return () => clearInterval(id);
  }, [loadPending]);

  // Re-evaluate "expired" without needing a reload.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(id);
  }, []);

  // Role matrix: connected wallet keys vs. the keys stored in the escrow datum.
  const perms = useMemo(() => {
    const r = resolveRole(ownedKeyHashes, escrow.initiatorHash, escrow.beneficiaryHash);
    return getPermissions({
      isInitiator: r.isInitiator,
      isBeneficiary: r.isBeneficiary,
      expired: escrow.deadlineMs !== null && escrow.deadlineMs > 0 && now >= escrow.deadlineMs,
      refundDisabled: escrow.deadlineMs === 0,
    });
  }, [ownedKeyHashes, escrow, now]);

  const net = networkId ?? 0;
  // Prefer the on-chain payout address (full base address — where the funds
  // actually land); fall back to the derived enterprise form for old datums.
  const initiatorAddr = escrow.initiatorPayout ?? enterpriseAddressFromKeyHash(escrow.initiatorHash, net);
  const beneficiaryAddr = escrow.beneficiaryPayout ?? enterpriseAddressFromKeyHash(escrow.beneficiaryHash, net);

  const sameWallet = perms.isInitiator && perms.isBeneficiary;
  const myHash = perms.isInitiator ? escrow.initiatorHash : escrow.beneficiaryHash;
  const pendingMine = !!pending && ownedKeyHashes.includes(pending.requestedByHash);
  const pendingFromOther = !!pending && !pendingMine;

  // Build the cancel tx (paid by this wallet).
  const buildCancelTx = async (): Promise<string> => {
    const [usedAddress] = await wallet.getUsedAddresses();
    const address = await wallet.getChangeAddress().catch(() => usedAddress);
    const response = await fetch("/api/escrows/cancel", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ txHash: escrow.txHash, outputIndex: escrow.index, address }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Failed to build cancel transaction");
    return result.tx as string;
  };

  const withdrawRequest = async () => {
    await fetch(`/api/escrows/cancel/pending/${escrow.txHash}`, { method: "DELETE" }).catch(() => {});
    setPending(null);
    setNotice("");
  };

  // Two different wallets: first party requests, second party approves and submits.
  const handleTwoPartyCancel = async () => {
    setAction("cancel");
    setStatus("building");
    setError("");
    setNotice("");
    try {
      if (pendingFromOther && pending) {
        // Approve: add my signature on top of the requester's, then submit.
        const mine = await wallet.signTxWitness(pending.tx, true);
        const withFirst = await wallet.assembleTx(pending.tx, pending.witnessSet);
        const full = await wallet.assembleTx(withFirst, mine);
        const txId = await wallet.submitTx(full);
        await withdrawRequest();
        setTxHash(txId);
        setStatus("success");
      } else {
        // Request: build, sign my part, park it for the other party.
        if (!myHash) throw new Error("Could not determine your key for this escrow");
        const tx = await buildCancelTx();
        const witnessSet = await wallet.signTxWitness(tx, true);
        const res = await fetch("/api/escrows/cancel/pending", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ txHash: escrow.txHash, tx, witnessSet, requestedByHash: myHash }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Failed to save the cancel request");
        setPending(data.pending);
        setNotice("Cancel requested. The other party will see an approve button as soon as they open this escrow.");
        setStatus("idle");
      }
    } catch (err: any) {
      console.error("cancel failed:", err);
      setError(err.message || "Transaction failed");
      setStatus("error");
    }
  };

  const handleAction = async (type: ActionType) => {
    if (!perms[type].enabled) return;
    if (type === "cancel" && !sameWallet) return handleTwoPartyCancel();
    setAction(type);
    setStatus("building");
    setError("");

    try {
      // Call BFF to build the transaction (the connected wallet pays fees/collateral)
      const [usedAddress] = await wallet.getUsedAddresses();
      const address = await wallet.getChangeAddress().catch(() => usedAddress);
      const response = await fetch(`/api/escrows/${type}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          txHash: escrow.txHash,
          outputIndex: escrow.index,
          address,
        }),
      });

      const result = await response.json();

      if (!response.ok) {
        throw new Error(result.error || `Failed to ${type} escrow`);
      }

      // Sign and submit the transaction
      const tx = result.tx;
      const signedTx = await wallet.signTx(tx, true);
      const txId = await wallet.submitTx(signedTx);

      setTxHash(txId);
      setStatus("success");
    } catch (err: any) {
      console.error(`${type} failed:`, err);
      setError(err.message || "Transaction failed");
      setStatus("error");
    }
  };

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
        <p className="text-sm font-mono bg-[var(--muted)] p-3 rounded mb-6 break-all">{txHash}</p>
        <button onClick={onBack} className="btn btn-primary">
          Back to Dashboard
        </button>
      </div>
    );
  }

  const busy = status === "building";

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
      {perm.enabled && perm.note && <p className="text-xs text-amber-300/80 mt-1 ml-1">{perm.note}</p>}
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
          <span className="font-mono">{escrow.txHash.slice(0, 16)}...</span>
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
          <span className="font-mono">{initiatorAddr ? shortAddress(initiatorAddr, 12, 4) : "—"}</span>
        </p>
        <p className="text-sm text-[var(--secondary-foreground)]">
          <span className="text-[var(--muted-foreground)]">Beneficiary:</span>{" "}
          <span className="font-mono">{beneficiaryAddr ? shortAddress(beneficiaryAddr, 12, 4) : "—"}</span>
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
        {renderAction("refund", perms.refund, "btn-warning", "⏰ Refund to Initiator (after deadline)")}
        {renderAction(
          "cancel",
          pendingMine
            ? { enabled: false, reason: "Cancel requested — waiting for the other party to approve." }
            : pendingFromOther
              ? { enabled: true, note: "The other party already signed. Your signature completes the cancel." }
              : sameWallet || !perms.cancel.enabled
                ? perms.cancel
                : { enabled: true, note: "Needs both signatures: the other party will be asked to approve." },
          "btn-danger",
          pendingFromOther
            ? "✍️ Approve cancel & submit"
            : sameWallet
              ? "🤝 Cancel (dual signature)"
              : "🤝 Request cancel",
        )}
        {pendingMine && (
          <button onClick={withdrawRequest} className="text-xs text-[var(--primary)] underline ml-1">
            Withdraw cancel request
          </button>
        )}
      </div>

      {busy && (
        <div className="mt-4 p-3 rounded bg-[var(--muted)] text-center">
          <div className="animate-spin w-6 h-6 border-2 border-[var(--primary)] border-t-transparent rounded-full mx-auto mb-2" />
          <p className="text-sm text-[var(--secondary-foreground)]">Building {action} transaction...</p>
        </div>
      )}

      {notice && (
        <div className="mt-4 p-3 rounded bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 text-sm">
          {notice}
        </div>
      )}

      {status === "error" && (
        <div className="mt-4 p-3 rounded bg-red-500/10 border border-red-500/30 text-red-400 text-sm">{error}</div>
      )}
    </div>
  );
}
