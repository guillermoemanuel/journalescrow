import { toast } from "sonner";
import { useEffect, useState } from "react";

interface CreateEscrowProps {
  onSuccess: () => void;
  wallet: any;
}

// Bech32 alphabet (no: b, i, o, 1)
const BECH32_ALPHABET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
const BECH32_DATA_REGEX = new RegExp(`^[${BECH32_ALPHABET}]+$`);

function validateCardanoAddress(address: string): string | null {
  if (!address || !address.trim()) return "Address is required";
  const addr = address.trim();

  // Cardano payment addresses: addr_test1 (testnet) or addr1 (mainnet)
  if (!/^(addr_test1|addr1|addr_shared1|stake_test1|stake1)/.test(addr)) {
    return "Invalid address format. Expected a Cardano payment address (addr_test1... or addr1...)";
  }

  // Payment addresses must have a '1' separator with valid bech32 data after it
  const separatorIdx = addr.indexOf("1", addr.length > 4 ? 4 : 0);
  if (separatorIdx <= 0) return "Malformed address: missing checksum separator";

  const dataPart = addr.slice(separatorIdx + 1);
  if (dataPart.length < 32) return "Malformed address: too short";
  if (!BECH32_DATA_REGEX.test(dataPart)) {
    return `Invalid character in address. Allowed alphabet: ${BECH32_ALPHABET} (note: no 'b', 'i', 'o' or '1' in the data part)`;
  }

  // Reject stake addresses for beneficiary (payment required)
  if (addr.startsWith("stake_")) {
    return "Stake addresses are not valid as escrow beneficiaries. Use a payment address (addr_...)";
  }

  return null;
}

export function CreateEscrow({ onSuccess, wallet }: CreateEscrowProps) {
  const [beneficiary, setBeneficiary] = useState("");
  const [beneficiaryError, setBeneficiaryError] = useState<string | null>(null);
  const [amount, setAmount] = useState("10");
  const [deadlineHours, setDeadlineHours] = useState("24");
  const [feeBps, setFeeBps] = useState("25");
  const [journalRef, setJournalRef] = useState("");
  const [status, setStatus] = useState<"idle" | "building" | "success" | "error">("idle");
  const [txHash, setTxHash] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    if (status === "error" && error) toast.error(error);
    if (status === "success") toast.success("Escrow created on-chain");
  }, [status, error]);

  const handleBeneficiaryChange = (value: string) => {
    setBeneficiary(value);
    if (value.trim()) {
      setBeneficiaryError(validateCardanoAddress(value));
    } else {
      setBeneficiaryError(null);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    // Validate beneficiary before submitting
    const benError = validateCardanoAddress(beneficiary);
    if (benError) {
      setBeneficiaryError(benError);
      return;
    }

    setStatus("building");
    setError("");

    try {
      // Call BFF to build the transaction
      const addresses = await wallet.getUsedAddresses();
      const initiatorAddress = addresses[0];
      const utxos = await wallet.getUtxos();
      const changeAddress = await wallet.getChangeAddress();
      if (!utxos || utxos.length === 0) {
        throw new Error(
          "Your wallet has no UTxOs on the network it's connected to. Switch it to Preprod and fund it with test ADA from the Cardano faucet.",
        );
      }

      const response = await fetch("/api/escrows/create", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          initiator: initiatorAddress,
          changeAddress,
          utxos,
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
        <p className="text-sm font-mono bg-[var(--muted)] p-3 rounded mb-6 break-all">{txHash}</p>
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
          <label className="label" htmlFor="beneficiary">
            Beneficiary Address
          </label>
          <input
            id="beneficiary"
            type="text"
            className={`input ${beneficiaryError ? "border-destructive focus:border-destructive" : ""}`}
            placeholder="addr_test1... or addr1..."
            value={beneficiary}
            onChange={(e) => handleBeneficiaryChange(e.target.value)}
            required
          />
          {beneficiaryError && <p className="mt-1 text-xs text-destructive">{beneficiaryError}</p>}
        </div>

        <div className="grid grid-cols-2 gap-4">
          <div>
            <label className="label" htmlFor="amount">
              Amount (ADA)
            </label>
            <input
              id="amount"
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
            <label className="label" htmlFor="fee">
              Fee (bps)
            </label>
            <input
              id="fee"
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
          <label className="label" htmlFor="deadline">
            Deadline (hours)
          </label>
          <input
            id="deadline"
            type="number"
            className="input"
            min="1"
            value={deadlineHours}
            onChange={(e) => setDeadlineHours(e.target.value)}
            required
          />
        </div>

        <div>
          <label className="label" htmlFor="reference">
            Journal Reference (optional)
          </label>
          <input
            id="reference"
            type="text"
            className="input"
            placeholder="my-journal-entry"
            maxLength={32}
            value={journalRef}
            onChange={(e) => setJournalRef(e.target.value)}
          />
        </div>

        {status === "error" && (
          <div className="p-3 rounded bg-destructive/10 border border-destructive/30 text-destructive text-sm">
            {error}
          </div>
        )}

        <button type="submit" disabled={status === "building"} className="btn btn-primary w-full">
          {status === "building" ? "Building transaction..." : "Create Escrow"}
        </button>
      </form>
    </div>
  );
}
