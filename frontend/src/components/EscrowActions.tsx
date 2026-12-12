import { useState } from "react";

interface EscrowActionsProps {
  escrow: {
    txHash: string;
    index: number;
  };
  onBack: () => void;
  wallet: any;
}

export function EscrowActions({ escrow, onBack, wallet }: EscrowActionsProps) {
  const [action, setAction] = useState<"release" | "refund" | "cancel" | null>(null);
  const [status, setStatus] = useState<"idle" | "building" | "success" | "error">("idle");
  const [txHash, setTxHash] = useState("");
  const [error, setError] = useState("");

  const handleAction = async (type: "release" | "refund" | "cancel") => {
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
          Your escrow has been ${action}d on-chain.
        </p>
        <p className="text-sm font-mono bg-[var(--muted)] p-3 rounded mb-6 break-all">
          {txHash}
        </p>
        <button onClick={onBack} className="btn btn-primary">
          Back to Dashboard
        </button>
      </div>
    );
  }

  return (
    <div className="max-w-lg mx-auto">
      <button onClick={onBack} className="text-sm text-[var(--primary)] mb-4">
        ← Back to Dashboard
      </button>

      <div className="card mb-6">
        <h3 className="font-semibold mb-2">Escrow Details</h3>
        <p className="text-sm text-[var(--secondary-foreground)]">
          <span className="text-[var(--muted-foreground)]">Tx:</span>{" "}
          <span className="font-mono">{escrow.txHash.slice(0, 16)}...</span>
        </p>
        <p className="text-sm text-[var(--secondary-foreground)]">
          <span className="text-[var(--muted-foreground)]">Output:</span>{" "}
          {escrow.index}
        </p>
      </div>

      <div className="space-y-3">
        <button
          onClick={() => handleAction("release")}
          disabled={status === "building"}
          className="btn btn-success w-full justify-start"
        >
          🚀 Release to Beneficiary
        </button>
        <button
          onClick={() => handleAction("refund")}
          disabled={status === "building"}
          className="btn btn-warning w-full justify-start"
        >
          ⏰ Refund to Initiator (after deadline)
        </button>
        <button
          onClick={() => handleAction("cancel")}
          disabled={status === "building"}
          className="btn btn-danger w-full justify-start"
        >
          🤝 Cancel (dual signature)
        </button>
      </div>

      {status === "building" && (
        <div className="mt-4 p-3 rounded bg-[var(--muted)] text-center">
          <div className="animate-spin w-6 h-6 border-2 border-[var(--primary)] border-t-transparent rounded-full mx-auto mb-2" />
          <p className="text-sm text-[var(--secondary-foreground)]">
            Building ${action} transaction...
          </p>
        </div>
      )}

      {status === "error" && (
        <div className="mt-4 p-3 rounded bg-red-500/10 border border-red-500/30 text-red-400 text-sm">
          {error}
        </div>
      )}
    </div>
  );
}