import { LoadingSkeleton } from "./LoadingSkeleton";
import { toast } from "sonner";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useWallet } from "../context/WalletContext";
import { resolveRole } from "../lib/roles";
import { explorerTx, fmtAda, short } from "../lib/explorer";

/**
 * Historial on-chain completo leído por el BFF (`GET /api/journal`): cada tx
 * que toca la dirección del script, clasificada por su redeemer. Espejo de la
 * pestaña Journal del modo live, pero contra la chain real.
 */
export type JournalEventType = "created" | "released" | "refunded" | "cancelled" | "unwound";

type JournalEvent = {
  type: JournalEventType;
  txHash: string;
  blockHeight: number | null;
  /** Unix seconds (Blockfrost). */
  blockTime: number | null;
  lovelace: string;
  journalRef: string | null;
  initiatorHash: string | null;
  beneficiaryHash: string | null;
  initiatorPayout: string | null;
  beneficiaryPayout: string | null;
  deadlineMs: number | null;
  feeBps: number | null;
};

const EVENT_LABEL: Record<JournalEventType, string> = {
  created: "🔒 Escrow created",
  released: "🚀 Released to beneficiary",
  refunded: "💰 Refunded to initiator",
  cancelled: "✅ Cancelled (both signed)",
  unwound: "↩️ Unwound (refund/cancel)",
};

const EVENT_BADGE: Record<JournalEventType, string> = {
  created: "bg-primary/15 text-primary border-primary/30",
  released: "bg-success/15 text-success border-success/30",
  refunded: "bg-warning/15 text-warning border-warning/30",
  cancelled: "bg-accent-foreground/15 text-accent-foreground border-accent-foreground/30",
  unwound: "bg-[var(--muted)] text-[var(--muted-foreground)] border-[var(--border)]",
};

export function Journal() {
  const { ownedKeyHashes } = useWallet();
  const [events, setEvents] = useState<JournalEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // "Only mine" is the default: the journal is long, so start with your own escrows.
  const [onlyMine, setOnlyMine] = useState(true);
  useEffect(() => {
    if (error) toast.error(error);
  }, [error]);

  const fetchJournal = useCallback(async () => {
    try {
      const res = await fetch("/api/journal");
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
      setEvents(Array.isArray(data.journal) ? data.journal : []);
      setError(null);
    } catch (err: any) {
      setError(err.message || "Failed to fetch the journal");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchJournal();
    const id = setInterval(fetchJournal, 10000);
    return () => clearInterval(id);
  }, [fetchJournal]);

  const owned = useMemo(
    () => new Set(ownedKeyHashes.map((h) => h.toLowerCase())),
    [ownedKeyHashes],
  );
  const isMine = (ev: JournalEvent) =>
    (!!ev.initiatorHash && owned.has(ev.initiatorHash.toLowerCase())) ||
    (!!ev.beneficiaryHash && owned.has(ev.beneficiaryHash.toLowerCase()));

  const visible = onlyMine ? events.filter(isMine) : events;

  if (loading && events.length === 0) {
    return <LoadingSkeleton label="Loading journal…" />;
  }

  return (
    <div>
      <div className="flex items-center justify-between mb-6 gap-3 flex-wrap">
        <div>
          <h2 className="text-2xl font-bold">Journal</h2>
          <p className="text-sm text-[var(--muted-foreground)]">
            Every escrow that touched the contract, straight from the chain.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <label className="flex items-center gap-2 text-sm text-[var(--secondary-foreground)] cursor-pointer">
            <input
              type="checkbox"
              checked={onlyMine}
              onChange={(e) => setOnlyMine(e.target.checked)}
            />
            Only mine
          </label>
          <button onClick={fetchJournal} disabled={loading} className="btn btn-secondary text-sm">
            {loading ? "Refreshing…" : "Refresh"}
          </button>
        </div>
      </div>

      {error && (
        <div className="mb-4 p-3 rounded bg-destructive/10 border border-destructive/30 text-destructive text-sm">
          {error}
        </div>
      )}

      <div className="space-y-2">
        {visible.length === 0 ? (
          <div className="card text-center text-[var(--secondary-foreground)]">
            {onlyMine && events.length > 0
              ? "None of the journal events involve this wallet."
              : "No events yet."}
          </div>
        ) : (
          visible.map((ev) => {
            const role = resolveRole(ownedKeyHashes, ev.initiatorHash, ev.beneficiaryHash).role;
            return (
              <div key={ev.txHash} className="card py-3 flex flex-wrap items-center gap-3 text-sm">
                <span className="text-[var(--muted-foreground)] text-xs whitespace-nowrap">
                  {ev.blockTime ? new Date(ev.blockTime * 1000).toLocaleString() : "—"}
                </span>
                <span className={`text-xs px-2 py-0.5 rounded-full border ${EVENT_BADGE[ev.type] ?? EVENT_BADGE.unwound}`}>
                  {EVENT_LABEL[ev.type] ?? "On-chain transaction"}
                </span>
                <span className="font-semibold whitespace-nowrap">
                  {ev.lovelace != null ? `${fmtAda(ev.lovelace)} ADA` : "Amount not provided"}
                </span>
                {ev.journalRef && (
                  <span className="text-[var(--secondary-foreground)]">“{ev.journalRef}”</span>
                )}
                {role !== "observer" && (
                  <span className="text-xs text-[var(--muted-foreground)]">
                    you · {role === "both" ? "initiator + beneficiary" : role}
                  </span>
                )}
                {ev.blockHeight !== null && (
                  <span className="text-xs text-[var(--muted-foreground)] font-mono">
                    #{ev.blockHeight}
                  </span>
                )}
                <a
                  className="ml-auto text-xs underline text-[var(--primary)] whitespace-nowrap"
                  href={explorerTx(ev.txHash)}
                  target="_blank"
                  rel="noreferrer"
                  title={ev.txHash}
                >
                  {short(ev.txHash, 8, 6)} ↗ Cardanoscan
                </a>
              </div>
            );
          })
        )}
      </div>

      <p className="text-xs text-[var(--muted-foreground)] mt-4 text-right">
        auto-refresh every 10 s · {visible.length} of {events.length} events
      </p>
    </div>
  );
}
