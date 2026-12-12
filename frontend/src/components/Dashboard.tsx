import { useCallback, useEffect, useMemo, useState } from "react";
import { useWallet } from "../context/WalletContext";
import { enterpriseAddressFromKeyHash, shortAddress } from "../lib/cardano";
import { resolveRole, type EscrowRole, type EscrowSummary } from "../lib/roles";

interface DashboardProps {
  onSelectEscrow: (escrow: EscrowSummary) => void;
}

// Shape returned by GET /api/escrows (terms decoded server-side from the inline datum).
type ApiEscrow = {
  txHash: string;
  outputIndex: number;
  lovelace: string;
  initiatorHash: string | null;
  beneficiaryHash: string | null;
  initiatorPayout: string | null;
  beneficiaryPayout: string | null;
  deadlineMs: number | null;
  feeBps: number | null;
  journalRef: string | null;
};

const ROLE_BADGE: Record<EscrowRole, { text: string; cls: string }> = {
  initiator: { text: "Initiator", cls: "bg-blue-500/15 text-blue-300 border-blue-500/30" },
  beneficiary: { text: "Beneficiary", cls: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30" },
  both: { text: "Initiator + Beneficiary", cls: "bg-purple-500/15 text-purple-300 border-purple-500/30" },
  observer: { text: "Not your escrow", cls: "bg-[var(--muted)] text-[var(--muted-foreground)] border-[var(--border)]" },
};

export function Dashboard({ onSelectEscrow }: DashboardProps) {
  const { ownedKeyHashes, networkId } = useWallet();
  const [escrows, setEscrows] = useState<EscrowSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [onlyMine, setOnlyMine] = useState(false);
  // txHash -> requestedByHash for two-party cancel requests parked in the BFF.
  const [pendingByTx, setPendingByTx] = useState<Map<string, string>>(new Map());

  const fetchEscrows = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      // Through the BFF (keeps the Blockfrost key on the server).
      const res = await fetch("/api/escrows");
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);

      const parsed: EscrowSummary[] = (data.escrows as ApiEscrow[]).map((e) => ({
        txHash: e.txHash,
        index: e.outputIndex,
        lovelace: Number(e.lovelace),
        deadlineMs: e.deadlineMs,
        feeBps: e.feeBps,
        journalRef: e.journalRef,
        initiatorHash: e.initiatorHash,
        beneficiaryHash: e.beneficiaryHash,
        initiatorPayout: e.initiatorPayout,
        beneficiaryPayout: e.beneficiaryPayout,
      }));
      setEscrows(parsed);
    } catch (err: any) {
      console.error("Failed to fetch escrows:", err);
      setError(err.message || "Failed to fetch escrows");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchEscrows();
  }, [fetchEscrows]);

  // Cancel requests parked by the other party (auto-refreshed): the badge tells
  // you a co-signature is needed before even opening the escrow.
  const fetchPendingCancels = useCallback(async () => {
    try {
      const res = await fetch("/api/escrows/cancel/pending");
      const data = await res.json().catch(() => ({}));
      const list: Array<{ txHash: string; requestedByHash: string }> = Array.isArray(data.pending)
        ? data.pending
        : [];
      setPendingByTx(new Map(list.map((p) => [p.txHash, p.requestedByHash])));
    } catch {
      /* keep last known state */
    }
  }, []);

  useEffect(() => {
    fetchPendingCancels();
    const id = setInterval(fetchPendingCancels, 5000);
    return () => clearInterval(id);
  }, [fetchPendingCancels]);

  // Roles are recomputed whenever the connected wallet / account changes.
  const rows = useMemo(
    () =>
      escrows.map((escrow) => ({
        escrow,
        ...resolveRole(ownedKeyHashes, escrow.initiatorHash, escrow.beneficiaryHash),
      })),
    [escrows, ownedKeyHashes],
  );
  const visible = onlyMine ? rows.filter((r) => r.role !== "observer") : rows;

  if (loading && escrows.length === 0) {
    return (
      <div className="text-center py-12">
        <div className="animate-spin w-8 h-8 border-2 border-[var(--primary)] border-t-transparent rounded-full mx-auto" />
        <p className="mt-4 text-[var(--secondary-foreground)]">Loading escrows...</p>
      </div>
    );
  }

  return (
    <div>
      <div className="flex items-center justify-between mb-6 gap-3 flex-wrap">
        <h2 className="text-2xl font-bold">Dashboard</h2>
        <div className="flex items-center gap-3">
          <label className="flex items-center gap-2 text-sm text-[var(--secondary-foreground)] cursor-pointer">
            <input type="checkbox" checked={onlyMine} onChange={(e) => setOnlyMine(e.target.checked)} />
            Only my escrows
          </label>
          <button onClick={fetchEscrows} disabled={loading} className="btn btn-secondary text-sm">
            {loading ? "Refreshing…" : "Refresh"}
          </button>
        </div>
      </div>

      {error && (
        <div className="mb-4 p-3 rounded bg-red-500/10 border border-red-500/30 text-red-400 text-sm">{error}</div>
      )}

      {visible.length === 0 ? (
        <div className="text-center py-12 card">
          <p className="text-[var(--secondary-foreground)]">
            {onlyMine && rows.length > 0 ? "None of the active escrows involve this wallet." : "No active escrows found."}
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {visible.map(({ escrow, role }) => {
            const badge = ROLE_BADGE[role];
            const requestedBy = pendingByTx.get(escrow.txHash);
            const mineHashes = new Set(ownedKeyHashes.map((h) => h.toLowerCase()));
            const waitingOther = !!requestedBy && mineHashes.has(requestedBy.toLowerCase());
            const canApprove = !!requestedBy && !waitingOther && role !== "observer";
            const net = networkId ?? 0;
            // Prefer the on-chain payout address (full base address); fall back
            // to the derived enterprise form for datums without it.
            const ini = escrow.initiatorPayout ?? enterpriseAddressFromKeyHash(escrow.initiatorHash, net);
            const ben = escrow.beneficiaryPayout ?? enterpriseAddressFromKeyHash(escrow.beneficiaryHash, net);
            return (
              <div
                key={`${escrow.txHash}#${escrow.index}`}
                className="card flex items-center justify-between hover:border-[var(--primary)]/50 transition-colors cursor-pointer"
                onClick={() => onSelectEscrow(escrow)}
              >
                <div className="flex-1">
                  <div className="flex items-center gap-3 mb-2 flex-wrap">
                    <span className="badge badge-active">active</span>
                    <span className={`text-xs px-2 py-0.5 rounded-full border ${badge.cls}`}>{badge.text}</span>
                    {canApprove && (
                      <span className="text-xs px-2 py-0.5 rounded-full border bg-amber-500/15 text-amber-300 border-amber-500/30">
                        🤝 Cancel pending — your co-sign needed
                      </span>
                    )}
                    {waitingOther && (
                      <span className="text-xs px-2 py-0.5 rounded-full border bg-[var(--muted)] text-[var(--muted-foreground)] border-[var(--border)]">
                        ⏳ Cancel requested — waiting for the other party
                      </span>
                    )}
                    <span className="text-sm text-[var(--muted-foreground)] font-mono">
                      {escrow.txHash.slice(0, 12)}...
                    </span>
                  </div>
                  <p className="text-sm text-[var(--secondary-foreground)]">
                    Journal: {escrow.journalRef ?? "—"}
                  </p>
                  <p className="text-xs text-[var(--muted-foreground)] font-mono mt-1">
                    From {ini ? shortAddress(ini, 12, 4) : "—"} → To {ben ? shortAddress(ben, 12, 4) : "—"}
                  </p>
                </div>
                <div className="text-right">
                  <p className="font-semibold">{(escrow.lovelace / 1_000_000).toFixed(2)} ADA</p>
                  <p className="text-xs text-[var(--muted-foreground)]">
                    Deadline:{" "}
                    {escrow.deadlineMs === null
                      ? "—"
                      : escrow.deadlineMs === 0
                        ? "none"
                        : new Date(escrow.deadlineMs).toLocaleString()}
                  </p>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
