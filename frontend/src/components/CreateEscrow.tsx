import { useState } from "react";

interface CreateEscrowProps {
  onSuccess: () => void;
  wallet: any;
}

export function CreateEscrow({ onSuccess, wallet }: CreateEscrowProps) {
  const [beneficiary, setBeneficiary] = useState("");
  const [amount, setAmount] = useState("10");
  const [deadlineHours, setDeadlineHours] = useState("24");
  const [feeBps, setFeeBps] = useState("25");
  const [journalRef, setJournalRef] = useState("");
  const [status, setStatus] = useState<"idle" | "building" | "success" | "error">("idle");
  const [txHash, setTxHash] = useState("");
  const [error, setError] = useState("");

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setStatus("building");
    setError("");

    try {
      // Call BFF to build the transaction
      const addresses = await wallet.getUsedAddresses();
      const initiatorAddress = addresses[0];

      const response = await fetch("/api/escrows/create", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          initiator: initiatorAddress,
          beneficiary,
          amountAda: parseInt(amount),
          deadlineHours: parseInt(deadlineHours),
          feeBps: parseInt(feeBps),
          journalRef: journalRef || "journal-escrow",
        }),
      });

      const result = await response.json();

      if (!response.ok) {
        throw new Error(result.error || "Failed to create escrow");
      }

      // Sign and submit the transaction
      const tx = result.tx;
      const signedTx = await wallet.signTx(tx, true);
      const txId = await wallet.submitTx(signedTx);

      setTxHash(txId);
      setStatus("success");
    } catch (err: any) {
      console.error("Create failed:", err);
      setError(err.message || "Transaction failed");
      setStatus("error");
    }
  };

  if (status === "success") {
    return (
      <div className="max-w-lg mx-auto text-center py-12">
        <div className="text-5xl mb-4">✅</div>
        <h2 className="text-2xl font-bold mb-2">Escrow Created!</h2>
        <p className="text-[var(--secondary-foreground)] mb-4">
          Your escrow has been locked on-chain.
        </p>
        <p className="text-sm font-mono bg-[var(--muted)] p-3 rounded mb-6 break-all">
          {txHash}
        </p>
        <button onClick={onSuccess} className="btn btn-primary">
          View Dashboard
        </button>
      </div>
    );
  }

  return (
    <div className="max-w-lg mx-auto">
      <h2 className="text-2xl font-bold mb-6">Create Escrow</h2>

      <form onSubmit={handleSubmit} className="space-y-5">
        <div>
          <label className="label">Beneficiary Address</label>
          <input
            type="text"
            className="input"
            placeholder="addr_test1..."
            value={beneficiary}
            onChange={(e) => setBeneficiary(e.target.value)}
            required
          />
        </div>

        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className="label">Amount (ADA)</label>
            <input
              type="number"
              className="input"
              min="1"
              step="1"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              required
            />
          </div>
          <div>
            <label className="label">Fee (bps)</label>
            <input
              type="number"
              className="input"
              min="0"
              max="10000"
              value={feeBps}
              onChange={(e) => setFeeBps(e.target.value)}
            />
          </div>
        </div>

        <div>
          <label className="label">Deadline (hours)</label>
          <input
            type="number"
            className="input"
            min="1"
            value={deadlineHours}
            onChange={(e) => setDeadlineHours(e.target.value)}
            required
          />
        </div>

        <div>
          <label className="label">Journal Reference (optional)</label>
          <input
            type="text"
            className="input"
            placeholder="my-journal-entry"
            maxLength={32}
            value={journalRef}
            onChange={(e) => setJournalRef(e.target.value)}
          />
        </div>

        {status === "error" && (
          <div className="p-3 rounded bg-red-500/10 border border-red-500/30 text-red-400 text-sm">
            {error}
          </div>
        )}

        <button
          type="submit"
          disabled={status === "building"}
          className="btn btn-primary w-full"
        >
          {status === "building" ? "Building transaction..." : "Create Escrow"}
        </button>
      </form>
    </div>
  );
}