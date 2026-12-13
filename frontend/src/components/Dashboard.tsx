import { LoadingSkeleton } from "./LoadingSkeleton";
import { toast } from "sonner";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useWallet } from "../context/WalletContext";
import { enterpriseAddressFromKeyHash, shortAddress } from "../lib/cardano";
import { resolveRole, type EscrowRole, type EscrowSummary, type Permission } from "../lib/roles";
import { explorerTx, short } from "../lib/explorer";
import { useEscrowActions, type ActionType, type PendingCancel } from "../hooks/useEscrowActions";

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
  initiator: { text: "Initiator", cls: "bg-primary/15 text-primary border-primary/30" },
  beneficiary: { text: "Beneficiary", cls: "bg-success/15 text-success border-success/30" },
  both: {
    text: "Initiator + Beneficiary",
    cls: "bg-accent-foreground/15 text-accent-foreground border-accent-foreground/30",
  },
  observer: {
    text: "Not your escrow",
    cls: "bg-[var(--muted)] text-[var(--muted-foreground)] border-[var(--border)]",
  },
};

const ACTION_LABEL: Record<ActionType, string> = {
  release: "Release",
  refund: "Refund",
  cancel: "Cancel",
};

export function Dashboard({ onSelectEscrow }: DashboardProps) {
  const { ownedKeyHashes, networkId } = useWallet();
  const [escrows, setEscrows] = useState<EscrowSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [onlyMine, setOnlyMine] = useState(false);
  useEffect(() => {
    if (error) toast.error(error);
  }, [error]);
  // txHash -> full cancel request parked in the BFF (fed to each row's hook).
  const [pendingByTx, setPendingByTx] = useState<Map<string, PendingCancel>>(new Map());
  // Last on-chain tx submitted from a row button (the escrow itself vanishes
  // from the list on success, so the confirmation lives up here).
  const [banner, setBanner] = useState<{ txHash: string; action: ActionType } | null>(null);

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
      const list: PendingCancel[] = Array.isArray(data.pending) ? data.pending : [];
      setPendingByTx(new Map(list.map((p) => [p.txHash, p])));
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

  // A row action just settled: refresh both lists so the spent escrow drops out
  // and any new cancel request shows up.
  const handleSubmitted = useCallback(
    (txHash: string, action: ActionType) => {
      setBanner({ txHash, action });
      fetchEscrows();
      fetchPendingCancels();
    },
    [fetchEscrows, fetchPendingCancels],
  );

  if (loading && escrows.length === 0) {
    return <LoadingSkeleton label="Loading escrows..." />;
  }

  return (
    <div>
      <div className="flex items-center justify-between mb-6 gap-3 flex-wrap">
        <h2 className="text-2xl font-bold">Dashboard</h2>
        <div className="flex items-center gap-3">
          <label className="flex items-center gap-2 text-sm text-[var(--secondary-foreground)] cursor-pointer">
            <input
              type="checkbox"
              checked={onlyMine}
              onChange={(e) => setOnlyMine(e.target.checked)}
            />
            Only my escrows
          </label>
          <button onClick={fetchEscrows} disabled={loading} className="btn btn-secondary text-sm">
            {loading ? "Refreshing…" : "Refresh"}
          </button>
        </div>
      </div>

      {banner && (
        <div className="mb-4 p-3 rounded bg-success/10 border border-success/30 text-success text-sm flex flex-wrap items-center gap-3">
          <span>
            ✅ {ACTION_LABEL[banner.action]} submitted —{" "}
            <span className="font-mono">{short(banner.txHash, 12, 6)}</span>
          </span>
          <a
            className="underline"
            href={explorerTx(banner.txHash)}
            target="_blank"
            rel="noreferrer"
          >
            Cardanoscan ↗
          </a>
          <span className="text-xs opacity-80">It takes ~20–40 s for the indexer to see it.</span>
          <button className="ml-auto text-xs underline opacity-80" onClick={() => setBanner(null)}>
            dismiss
          </button>
        </div>
      )}

      {error && (
        <div className="mb-4 p-3 rounded bg-destructive/10 border border-destructive/30 text-destructive text-sm">
          {error}
        </div>
      )}

      {visible.length === 0 ? (
        <div className="text-center py-12 card">
          <p className="text-[var(--secondary-foreground)]">
            {onlyMine && rows.length > 0
              ? "None of the active escrows involve this wallet."
              : "No active escrows found."}
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {visible.map(({ escrow, role }) => (
            <DashboardRow
              key={`${escrow.txHash}#${escrow.index}`}
              escrow={escrow}
              role={role}
              ownedKeyHashes={ownedKeyHashes}
              networkId={networkId}
              pending={pendingByTx.get(escrow.txHash) ?? null}
              onSelect={() => onSelectEscrow(escrow)}
              onSubmitted={handleSubmitted}
            />
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * One escrow card. The action buttons act in-row (build → sign → submit)
 * without opening the detail view; clicking anywhere else on the card still
 * navigates to the expanded detail.
 */
function DashboardRow({
  escrow,
  role,
  ownedKeyHashes,
  networkId,
  pending,
  onSelect,
  onSubmitted,
}: {
  escrow: EscrowSummary;
  role: EscrowRole;
  ownedKeyHashes: readonly string[];
  networkId: number | null;
  pending: PendingCancel | null;
  onSelect: () => void;
  onSubmitted: (txHash: string, action: ActionType) => void;
}) {
  const { perms, busy, notice, error, pendingMine, pendingFromOther, handleAction } =
    useEscrowActions(escrow, {
      pending,
      onSubmitted,
    });

  const badge = ROLE_BADGE[role];
  const mineHashes = new Set(ownedKeyHashes.map((h) => h.toLowerCase()));
  const waitingOther = !!pending && mineHashes.has(pending.requestedByHash.toLowerCase());
  const canApprove = !!pending && !waitingOther && role !== "observer";
  const net = networkId ?? 0;
  // Prefer the on-chain payout address (full base address); fall back
  // to the derived enterprise form for datums without it.
  const ini = escrow.initiatorPayout ?? enterpriseAddressFromKeyHash(escrow.initiatorHash, net);
  const ben = escrow.beneficiaryPayout ?? enterpriseAddressFromKeyHash(escrow.beneficiaryHash, net);

  const cancelPerm: Permission = pendingMine
    ? { enabled: false, reason: "Cancel requested — waiting for the other party to approve." }
    : pendingFromOther
      ? {
          enabled: true,
          reason: "The other party already signed — your signature completes the cancel.",
        }
      : perms.cancel;

  const cancelLabel = pendingFromOther ? "✍️" : "🤝";

  return (
    <div
      className="card hover:border-[var(--primary)]/50 transition-colors cursor-pointer"
      onClick={onSelect}
    >
      <div className="flex items-center justify-between gap-3">
        <div className="flex-1">
          <div className="flex items-center gap-3 mb-2 flex-wrap">
            <span className="badge badge-active">active</span>
            <span className={`text-xs px-2 py-0.5 rounded-full border ${badge.cls}`}>
              {badge.text}
            </span>
            {canApprove && (
              <span className="text-xs px-2 py-0.5 rounded-full border bg-warning/15 text-warning border-warning/30">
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

      {/* In-row actions: same permission matrix as the detail view. */}
      <div
        className="flex flex-wrap items-center gap-2 mt-3 pt-3 border-t border-[var(--border)]"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          className="btn btn-success text-sm"
          disabled={busy || !perms.release.enabled}
          title={perms.release.reason ?? "Release to beneficiary"}
          aria-label="Release"
          onClick={() => handleAction("release")}
        >
          🚀{perms.release.enabled ? " Release" : ""}
        </button>
        <button
          className="btn btn-warning text-sm"
          disabled={busy || !perms.refund.enabled}
          title={perms.refund.reason ?? "Refund to initiator (after deadline)"}
          aria-label="Refund"
          onClick={() => handleAction("refund")}
        >
          ⏰{perms.refund.enabled ? " Refund" : ""}
        </button>
        <button
          className="btn btn-danger text-sm"
          disabled={busy || !cancelPerm.enabled}
          title={cancelPerm.reason ?? cancelPerm.note ?? "Cancel (needs both signatures)"}
          aria-label="Cancel"
          onClick={() => handleAction("cancel")}
        >
          {cancelLabel}
          {cancelPerm.enabled && !pendingFromOther ? " Cancel" : ""}
        </button>

        {busy && (
          <span className="text-xs text-[var(--secondary-foreground)] flex items-center gap-2">
            <span className="animate-spin w-3.5 h-3.5 border-2 border-[var(--primary)] border-t-transparent rounded-full inline-block" />
            building & submitting…
          </span>
        )}
        {notice && <span className="text-xs text-success">{notice}</span>}
        {error && <span className="text-xs text-destructive">{error}</span>}
      </div>
    </div>
  );
}
