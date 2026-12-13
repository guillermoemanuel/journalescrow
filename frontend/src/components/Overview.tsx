import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowUpRight,
  Clock,
  Handshake,
  LockKeyhole,
  Plus,
  RefreshCw,
  Send,
  ShieldCheck,
  Wallet,
} from "lucide-react";
import { toast } from "sonner";
import { useWallet } from "../context/WalletContext";
import { WalletConnect } from "./WalletConnect";
import { LoadingSkeleton } from "./LoadingSkeleton";
import { resolveRole, type EscrowRole, type EscrowSummary } from "../lib/roles";
import { explorerTx, fmtAda, short } from "../lib/explorer";

// Shape returned by GET /api/escrows (same endpoint the escrow list uses).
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

const ROLE_LABEL: Record<EscrowRole, { text: string; cls: string }> = {
  initiator: { text: "Initiator", cls: "" },
  beneficiary: { text: "Beneficiary", cls: "status-claimed" },
  both: { text: "Initiator + Beneficiary", cls: "status-claimed" },
  observer: { text: "Observer", cls: "status-observer" },
};

const FEATURES = [
  {
    icon: Send,
    title: "Release",
    desc: "The initiator authorizes the payment to the beneficiary, with the protocol fee.",
  },
  {
    icon: Clock,
    title: "Refund",
    desc: "Once the time-lock expires, the full value returns to the initiator.",
  },
  {
    icon: Handshake,
    title: "Cancel",
    desc: "Both parties co-sign to unwind the escrow safely.",
  },
];

const formatDeadline = (ms: number | null) => {
  if (ms === null) return { date: "—", time: "" };
  if (ms === 0) return { date: "No refund deadline", time: "" };
  const d = new Date(ms);
  return {
    date: d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }),
    time: d.toLocaleTimeString("en-US", { hour12: false }),
  };
};

function Landing({ onCreate }: { onCreate: () => void }) {
  return (
    <>
      <div className="page-heading">
        <div>
          <div className="eyebrow">
            <span />
            YOUR ON-CHAIN WORKSPACE
          </div>
          <h1>Non-custodial conditional escrows.</h1>
          <p>
            Lock value on Cardano with three exit branches: release, refund after the time-lock, or
            cancel by mutual consent.
          </p>
        </div>
        <button className="btn btn-primary create-button" onClick={onCreate}>
          <Plus size={16} />
          Create escrow
        </button>
      </div>
      <div className="connect-panel">
        <span className="large-wallet">
          <Wallet size={32} />
        </span>
        <h2>Connect your wallet to get started</h2>
        <p>Use a Cardano wallet to create, sign and track your escrows.</p>
        <WalletConnect />
        <span className="secure-note">
          <ShieldCheck size={14} />
          Your funds always remain under your control
        </span>
      </div>
      <div className="feature-grid">
        {FEATURES.map(({ icon: Icon, title, desc }) => (
          <div className="card" key={title}>
            <span className="metric-icon">
              <Icon size={16} />
            </span>
            <h3 className="feature-title">{title}</h3>
            <p className="feature-desc">{desc}</p>
          </div>
        ))}
      </div>
    </>
  );
}

export function Overview({
  onCreate,
  onOpen,
}: {
  onCreate: () => void;
  onOpen: (escrow: EscrowSummary) => void;
}) {
  const { connected, ownedKeyHashes } = useWallet();
  const [escrows, setEscrows] = useState<EscrowSummary[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/escrows");
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
      setEscrows(
        (data.escrows as ApiEscrow[]).map((e) => ({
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
        })),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to fetch escrows");
    } finally {
      setLoading(false);
    }
  }, []);

  // Only query the API once a wallet is connected, as the previous UI did.
  useEffect(() => {
    if (connected) void load();
  }, [connected, load]);

  useEffect(() => {
    if (error) toast.error(error);
  }, [error]);

  const rows = useMemo(
    () =>
      escrows.map((escrow) => ({
        escrow,
        ...resolveRole(ownedKeyHashes, escrow.initiatorHash, escrow.beneficiaryHash),
      })),
    [escrows, ownedKeyHashes],
  );

  if (!connected) return <Landing onCreate={onCreate} />;

  const mine = rows.filter((r) => r.role !== "observer");
  const totalLocked = escrows.reduce((sum, e) => sum + e.lovelace, 0);
  const lockedMine = mine.reduce((sum, r) => sum + r.escrow.lovelace, 0);
  const now = Date.now();
  const upcoming = escrows
    .map((e) => e.deadlineMs)
    .filter((d): d is number => !!d && d > now)
    .sort((a, b) => a - b)[0];
  const next = formatDeadline(upcoming ?? null);
  const shown = [...mine, ...rows.filter((r) => r.role === "observer")].slice(0, 5);

  return (
    <>
      <div className="page-heading">
        <div>
          <div className="eyebrow">
            <span />
            YOUR ON-CHAIN WORKSPACE
          </div>
          <h1>A clearer view of your funds.</h1>
          <p>Track your escrows and follow every movement on Cardano.</p>
        </div>
        <button className="btn btn-primary create-button" onClick={onCreate}>
          <Plus size={16} />
          Create escrow
        </button>
      </div>

      {loading && escrows.length === 0 ? (
        <LoadingSkeleton label="Loading overview..." />
      ) : (
        <>
          <section className="metrics-grid" aria-label="Escrow metrics">
            <article className="metric-card total-card">
              <div className="metric-top">
                Total locked
                <span className="metric-icon">
                  <LockKeyhole size={16} />
                </span>
              </div>
              <div className="metric-value">
                {fmtAda(totalLocked)}
                <span className="metric-unit">ADA</span>
              </div>
              <div className="balance-sub">
                Locked in your escrows <strong>{fmtAda(lockedMine)} ADA</strong>
              </div>
            </article>
            <article className="metric-card">
              <div className="metric-top">
                Active escrows
                <span className="metric-icon warning-icon">
                  <ShieldCheck size={16} />
                </span>
              </div>
              <div className="metric-value">{escrows.length}</div>
              <div className="metric-note">
                Involving this wallet <strong>{mine.length}</strong>
              </div>
            </article>
            <article className="metric-card">
              <div className="metric-top">
                Next refund deadline
                <span className="metric-icon success-icon">
                  <Clock size={16} />
                </span>
              </div>
              <div className="metric-value metric-small">{upcoming ? next.date : "—"}</div>
              <div className="metric-note">
                {upcoming ? "Local time" : "No upcoming deadlines"} <strong>{next.time}</strong>
              </div>
            </article>
          </section>

          <section className="panel transactions-panel">
            <div className="panel-heading transaction-heading">
              <div>
                <h2>
                  Active escrows
                  <span className="count-badge">{escrows.length}</span>
                </h2>
                <p>Your escrows first, then the rest of the contract’s activity</p>
              </div>
              <button className="text-button" onClick={() => void load()} disabled={loading}>
                Refresh
                <RefreshCw size={14} />
              </button>
            </div>
            {shown.length === 0 ? (
              <div className="empty-state">
                <LockKeyhole size={25} />
                <h3>No active escrows</h3>
                <p>Create your first escrow to see it here.</p>
              </div>
            ) : (
              <div className="transaction-table-wrap">
                <table className="transaction-table">
                  <thead>
                    <tr>
                      <th>Escrow / reference</th>
                      <th>Amount</th>
                      <th>Your role</th>
                      <th>Refund deadline</th>
                      <th aria-label="Details" />
                    </tr>
                  </thead>
                  <tbody>
                    {shown.map(({ escrow, role }) => {
                      const deadline = formatDeadline(escrow.deadlineMs);
                      const label = ROLE_LABEL[role];
                      return (
                        <tr key={`${escrow.txHash}#${escrow.index}`} onClick={() => onOpen(escrow)}>
                          <td>
                            <div className="transaction-name">
                              <span className="tx-icon">
                                <LockKeyhole size={17} />
                              </span>
                              <div>
                                <button onClick={() => onOpen(escrow)}>
                                  {escrow.journalRef || "Escrow"}
                                </button>
                                <span>
                                  <a
                                    href={explorerTx(escrow.txHash)}
                                    target="_blank"
                                    rel="noreferrer"
                                    onClick={(e) => e.stopPropagation()}
                                  >
                                    <code>{short(escrow.txHash, 8, 4)}</code>
                                  </a>
                                </span>
                              </div>
                            </div>
                          </td>
                          <td>
                            <strong className="transaction-amount">
                              {fmtAda(escrow.lovelace)}
                              <span> ADA</span>
                            </strong>
                          </td>
                          <td>
                            <span className={`transaction-status ${label.cls}`}>
                              <span />
                              {label.text}
                            </span>
                          </td>
                          <td className="transaction-date">
                            {deadline.date}
                            <span>{deadline.time}</span>
                          </td>
                          <td>
                            <button
                              className="row-detail"
                              aria-label="Open escrow"
                              onClick={() => onOpen(escrow)}
                            >
                              <ArrowUpRight size={17} />
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
          <div className="audit-strip">
            <span>
              <ShieldCheck size={15} />A journal you can trust.
            </span>
            Every escrow is verifiable on-chain.
            <span className="audit-network">
              <span className="status-dot" />
              Cardano Preprod
            </span>
          </div>
        </>
      )}
    </>
  );
}
