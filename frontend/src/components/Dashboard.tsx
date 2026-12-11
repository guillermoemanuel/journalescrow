import { useState, useEffect } from "react";

interface Escrow {
  txHash: string;
  index: number;
  beneficiary: string;
  amount: string;
  deadline: Date;
  status: "active" | "released" | "refunded" | "cancelled";
  journalRef: string;
}

interface DashboardProps {
  onSelectEscrow: (txHash: string, index: number) => void;
}

export function Dashboard({ onSelectEscrow }: DashboardProps) {
  const [escrows, setEscrows] = useState<Escrow[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    fetchEscrows();
  }, []);

  const fetchEscrows = async () => {
    try {
      // Query Blockfrost for UTxOs at the script address
      const response = await fetch(
        "https://cardano-preprod.blockfrost-m1.dmtr.host/api/v0/addresses/addr_test1wzg7xdxuplvvtu68kcd5guyuxjswxt4s7xc059y8055w5kg9evxkd/utxos",
        {
          headers: { project_id: "blockfrost1jpafye57utwfwytdsed" },
        },
      );
      const utxos = await response.json();

      const parsed: Escrow[] = utxos.map((utxo: any) => ({
        txHash: utxo.tx_hash,
        index: utxo.output_index,
        beneficiary: "0fdc7800...", // Would parse from datum
        amount: (parseInt(utxo.amount[0].quantity) / 1_000_000).toFixed(2),
        deadline: new Date(Date.now() + 24 * 60 * 60 * 1000),
        status: "active" as const,
        journalRef: "journal-escrow",
      }));

      setEscrows(parsed);
    } catch (err) {
      console.error("Failed to fetch escrows:", err);
    } finally {
      setLoading(false);
    }
  };

  if (loading) {
    return (
      <div className="text-center py-12">
        <div className="animate-spin w-8 h-8 border-2 border-[var(--primary)] border-t-transparent rounded-full mx-auto" />
        <p className="mt-4 text-[var(--secondary-foreground)]">Loading escrows...</p>
      </div>
    );
  }

  return (
    <div>
      <div className="flex items-center justify-between mb-6">
        <h2 className="text-2xl font-bold">Dashboard</h2>
        <button onClick={fetchEscrows} className="btn btn-secondary text-sm">
          Refresh
        </button>
      </div>

      {escrows.length === 0 ? (
        <div className="text-center py-12 card">
          <p className="text-[var(--secondary-foreground)]">
            No active escrows found.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {escrows.map((escrow) => (
            <div
              key={`${escrow.txHash}#${escrow.index}`}
              className="card flex items-center justify-between hover:border-[var(--primary)]/50 transition-colors cursor-pointer"
              onClick={() => onSelectEscrow(escrow.txHash, escrow.index)}
            >
              <div className="flex-1">
                <div className="flex items-center gap-3 mb-2">
                  <span className={`badge badge-${escrow.status}`}>
                    {escrow.status}
                  </span>
                  <span className="text-sm text-[var(--muted-foreground)] font-mono">
                    {escrow.txHash.slice(0, 12)}...
                  </span>
                </div>
                <p className="text-sm text-[var(--secondary-foreground)]">
                  Journal: {escrow.journalRef}
                </p>
              </div>
              <div className="text-right">
                <p className="font-semibold">{escrow.amount} ADA</p>
                <p className="text-xs text-[var(--muted-foreground)]">
                  Deadline: {escrow.deadline.toLocaleDateString()}
                </p>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}