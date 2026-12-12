import { useCallback, useEffect, useRef, useState } from "react";

export type LiveRole = "initiator" | "beneficiary";

type Actor = { address: string; payoutAddress?: string; walletAda: number; payoutAda?: number };
type Status = {
  network: string;
  tipTimeMs: number;
  serverNowMs: number;
  escrowAddress: string;
  actors: { initiator: Actor; beneficiary: Actor; feeSink: Actor };
};
type LiveEscrow = {
  txHash: string;
  index: number;
  lovelace: number;
  deadlineMs: number;
  feeBps: number;
  journalRef: string;
  cancelRequested: boolean;
  mine: { initiator: boolean; beneficiary: boolean };
};
type JournalEvent = {
  id: number;
  ts: number;
  type: string;
  actor: LiveRole;
  txHash: string;
  escrowTx: string;
  lovelace?: number;
  note?: string;
};

const MIN_FEE_SINK_ADA = 1.2;
const explorerTx = (h: string) => `https://preprod.cardanoscan.io/transaction/${h}`;
const short = (s: string, a = 10, b = 6) => (s.length > a + b + 3 ? `${s.slice(0, a)}…${s.slice(-b)}` : s);
const fmt = (n: number) => n.toLocaleString(undefined, { maximumFractionDigits: 3 });

async function api<T = any>(role: LiveRole, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api/live${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { "Content-Type": "application/json", "x-live-role": role },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

const EVENT_LABEL: Record<string, string> = {
  created: "🔒 Escrow created",
  released: "🚀 Released to beneficiary",
  refunded: "💰 Refunded to initiator",
  cancel_requested: "🤝 Cancel requested",
  cancelled: "✅ Cancelled (both signed)",
};

export function LiveView({ role, onExit }: { role: LiveRole; onExit: () => void }) {
  const [status, setStatus] = useState<Status | null>(null);
  const [escrows, setEscrows] = useState<LiveEscrow[]>([]);
  const [events, setEvents] = useState<JournalEvent[]>([]);
  const [fatal, setFatal] = useState<string | null>(null);
  const [tab, setTab] = useState<"escrows" | "create" | "journal">("escrows");
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ kind: "ok" | "err"; text: string; tx?: string } | null>(null);
  const fetchedAt = useRef(Date.now());

  const refresh = useCallback(async () => {
    try {
      const [s, e, j] = await Promise.all([
        api<Status>(role, "/status"),
        api<{ escrows: LiveEscrow[] }>(role, "/escrows"),
        api<{ events: JournalEvent[] }>(role, "/journal"),
      ]);
      fetchedAt.current = Date.now();
      setStatus(s);
      setEscrows(e.escrows);
      setEvents(j.events);
      setFatal(null);
    } catch (err: any) {
      setFatal(err.message);
    }
  }, [role]);

  useEffect(() => {
    refresh();
    const id = setInterval(refresh, 6000);
    return () => clearInterval(id);
  }, [refresh]);

  // Approximate on-chain "now": last Preprod block time + time elapsed since we fetched it.
  const chainNow = status ? status.tipTimeMs + (Date.now() - fetchedAt.current) : Date.now();

  const run = async (label: string, path: string, body: unknown) => {
    setBusy(label);
    setNotice(null);
    try {
      const r = await api<{ txHash?: string }>(role, path, body);
      setNotice({ kind: "ok", text: `${label} submitted.`, tx: r.txHash });
      setTimeout(refresh, 1500);
    } catch (err: any) {
      setNotice({ kind: "err", text: err.message });
    } finally {
      setBusy(null);
    }
  };

  if (fatal) {
    return (
      <div className="max-w-xl mx-auto card text-center">
        <div className="text-4xl mb-3">🔌</div>
        <h2 className="text-xl font-bold mb-2">Live mode isn't ready</h2>
        <p className="text-sm text-red-400 mb-4 break-words">{fatal}</p>
        <p className="text-xs text-[var(--muted-foreground)] mb-4">
          Needs <code>LIVE_MODE=true</code> in the root <code>.env</code>, plus MNEMONIC,
          BENEFICIARY_MNEMONIC, FEE_SINK_ADDRESS and an API key in{" "}
          <code>off-chain/.env.local</code>. Restart the backend after editing.
        </p>
        <div className="flex gap-2 justify-center">
          <button className="btn btn-primary" onClick={refresh}>Retry</button>
          <button className="btn btn-secondary" onClick={onExit}>Exit live</button>
        </div>
      </div>
    );
  }
  if (!status) {
    return (
      <div className="text-center py-12">
        <div className="animate-spin w-8 h-8 border-2 border-[var(--primary)] border-t-transparent rounded-full mx-auto" />
        <p className="mt-4 text-[var(--secondary-foreground)]">Connecting to Preprod…</p>
      </div>
    );
  }

  const isIni = role === "initiator";

  return (
    <div className="space-y-6">
      {/* Session banner */}
      <div className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 text-emerald-300 text-sm px-4 py-2 flex flex-wrap items-center gap-3">
        <span>
          🟢 <strong>LIVE</strong> · {status.network} · Session:{" "}
          <strong>{isIni ? "Initiator (pays)" : "Beneficiary (receives)"}</strong>
        </span>
        <span className="text-xs opacity-80">Real transactions, signed with test wallets.</span>
        <button className="btn btn-secondary text-xs ml-auto" onClick={onExit}>Exit session</button>
      </div>

      {/* Actors */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {(["initiator", "beneficiary"] as LiveRole[]).map((r) => {
          const a = status.actors[r];
          const mineCard = r === role;
          return (
            <div key={r} className={`card ${mineCard ? "border-[var(--primary)]" : ""}`}>
              <div className="flex items-center justify-between mb-1">
                <h3 className="font-semibold capitalize">{r === "initiator" ? "👤 Initiator" : "🎯 Beneficiary"}</h3>
                {mineCard && <span className="text-xs text-[var(--primary)]">you</span>}
              </div>
              <p className="text-2xl font-bold">{fmt(a.walletAda)} <span className="text-sm font-normal">tADA</span></p>
              <p className="text-xs text-[var(--muted-foreground)]">wallet balance</p>
              <p className="text-sm mt-2">
                {fmt(a.payoutAda ?? 0)} tADA <span className="text-xs text-[var(--muted-foreground)]">received from escrows</span>
              </p>
              <p className="text-xs font-mono text-[var(--muted-foreground)] mt-2 break-all">{short(a.address, 14, 8)}</p>
            </div>
          );
        })}
        <div className="card">
          <h3 className="font-semibold mb-1">🏦 Protocol fee sink</h3>
          <p className="text-2xl font-bold">{fmt(status.actors.feeSink.walletAda)} <span className="text-sm font-normal">tADA</span></p>
          <p className="text-xs text-[var(--muted-foreground)]">collected fees</p>
          <p className="text-xs font-mono text-[var(--muted-foreground)] mt-2 break-all">{short(status.actors.feeSink.address, 14, 8)}</p>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex gap-4 border-b border-[var(--border)]">
        {([
          ["escrows", "Escrows"],
          ...(isIni ? [["create", "Create escrow"]] : []),
          ["journal", "Journal"],
        ] as [typeof tab, string][]).map(([id, label]) => (
          <button
            key={id}
            onClick={() => setTab(id)}
            className={`pb-2 text-sm font-medium ${tab === id ? "text-[var(--primary)] border-b-2 border-[var(--primary)]" : "text-[var(--secondary-foreground)]"}`}
          >
            {label}
          </button>
        ))}
        <button className="ml-auto pb-2 text-xs text-[var(--muted-foreground)]" onClick={refresh}>↻ refresh (auto every 6 s)</button>
      </div>

      {notice && (
        <div className={`p-3 rounded text-sm border ${notice.kind === "ok" ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-300" : "bg-red-500/10 border-red-500/30 text-red-400"}`}>
          {notice.text}{" "}
          {notice.tx && (
            <>
              <a className="underline" href={explorerTx(notice.tx)} target="_blank" rel="noreferrer">View on Cardanoscan ↗</a>
              <span className="block text-xs opacity-80 mt-1">It takes ~20–40 s for the chain to confirm and the indexer to see it.</span>
            </>
          )}
        </div>
      )}

      {tab === "create" && isIni && (
        <CreateForm
          busy={busy !== null}
          beneficiary={status.actors.beneficiary.address}
          onSubmit={(b) => run("Create escrow", "/create", b).then(() => setTab("escrows"))}
        />
      )}

      {tab === "escrows" && (
        <div className="space-y-4">
          {escrows.length === 0 && (
            <div className="card text-center text-[var(--secondary-foreground)]">
              No active escrows at the script address yet.
              {isIni && " Create one from the “Create escrow” tab."}
            </div>
          )}
          {escrows.map((e) => {
            const remaining = e.deadlineMs - chainNow;
            const expired = remaining <= 0;
            const fee = (e.lovelace * e.feeBps) / 10_000 / 1e6;
            const feeOut = Math.max(fee, MIN_FEE_SINK_ADA);
            const net = e.lovelace / 1e6 - fee;
            return (
              <div key={`${e.txHash}#${e.index}`} className="card">
                <div className="flex flex-wrap items-center gap-3 mb-2">
                  <span className="badge badge-active">active</span>
                  <a className="text-sm font-mono text-[var(--muted-foreground)] underline" href={explorerTx(e.txHash)} target="_blank" rel="noreferrer">{short(e.txHash, 12, 6)} ↗</a>
                  <span className="text-sm">“{e.journalRef}”</span>
                  <span className="ml-auto font-semibold">{fmt(e.lovelace / 1e6)} ADA</span>
                </div>
                <p className="text-xs text-[var(--secondary-foreground)] mb-1">
                  {isIni
                    ? `On release: beneficiary gets ${fmt(net)} ADA · fee sink gets ${fmt(feeOut)} ADA (${e.feeBps} bps, min-UTxO floor applies).`
                    : `Incoming: you'd receive ${fmt(net)} ADA when the initiator releases.`}
                </p>
                <p className="text-xs text-[var(--muted-foreground)] mb-3">
                  Deadline: {new Date(e.deadlineMs).toLocaleString()} —{" "}
                  {expired ? "expired on-chain (refund available)" : `${Math.ceil(remaining / 1000)} s left`}
                </p>

                {isIni ? (
                  <div className="flex flex-wrap gap-2">
                    <button className="btn btn-success" disabled={busy !== null} onClick={() => run("Release", "/release", { txHash: e.txHash })}>🚀 Release</button>
                    <button className="btn btn-warning" disabled={busy !== null || !expired} title={expired ? "" : "Only after the deadline"} onClick={() => run("Refund", "/refund", { txHash: e.txHash })}>⏰ Refund{expired ? "" : " (locked)"}</button>
                    <button className="btn btn-danger" disabled={busy !== null || e.cancelRequested} onClick={() => run("Cancel request", "/cancel/request", { txHash: e.txHash })}>
                      🤝 {e.cancelRequested ? "Cancel requested — waiting for beneficiary" : "Request cancel"}
                    </button>
                  </div>
                ) : e.cancelRequested ? (
                  <div className="flex items-center gap-3 p-3 rounded bg-amber-500/10 border border-amber-500/30">
                    <span className="text-sm text-amber-300">The initiator asked to cancel this escrow. Your co-signature is required.</span>
                    <button className="btn btn-danger ml-auto" disabled={busy !== null} onClick={() => run("Cancel (co-sign)", "/cancel/approve", { txHash: e.txHash })}>✍️ Approve & co-sign</button>
                  </div>
                ) : (
                  <p className="text-xs text-[var(--muted-foreground)]">Waiting on the initiator (release, refund after deadline, or cancel).</p>
                )}
              </div>
            );
          })}
          {busy && (
            <div className="p-3 rounded bg-[var(--muted)] text-center text-sm">
              <div className="animate-spin w-5 h-5 border-2 border-[var(--primary)] border-t-transparent rounded-full mx-auto mb-2" />
              {busy}: building, signing and submitting to Preprod…
            </div>
          )}
        </div>
      )}

      {tab === "journal" && (
        <div className="space-y-2">
          {events.length === 0 && <div className="card text-center text-[var(--secondary-foreground)]">No events yet.</div>}
          {events.map((ev) => (
            <div key={ev.id} className="card py-3 flex flex-wrap items-center gap-3 text-sm">
              <span className="text-[var(--muted-foreground)] text-xs">{new Date(ev.ts).toLocaleTimeString()}</span>
              <span>{EVENT_LABEL[ev.type] ?? ev.type}</span>
              {ev.lovelace !== undefined && <span className="font-semibold">{fmt(ev.lovelace / 1e6)} ADA</span>}
              {ev.note && <span className="text-[var(--secondary-foreground)]">“{ev.note}”</span>}
              <span className="text-xs text-[var(--muted-foreground)]">by {ev.actor}</span>
              {ev.type !== "cancel_requested" && (
                <a className="ml-auto text-xs underline text-[var(--primary)]" href={explorerTx(ev.txHash)} target="_blank" rel="noreferrer">Cardanoscan ↗</a>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function CreateForm({
  beneficiary,
  busy,
  onSubmit,
}: {
  beneficiary: string;
  busy: boolean;
  onSubmit: (body: { journalRef: string; amountAda: number; deadlineSeconds: number; feeBps: number }) => void;
}) {
  const [journalRef, setJournalRef] = useState("");
  const [amount, setAmount] = useState("10");
  const [deadline, setDeadline] = useState("3600");
  const [feeBps, setFeeBps] = useState("25");

  return (
    <form
      className="card max-w-lg space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit({ journalRef: journalRef || "journal-escrow", amountAda: Number(amount), deadlineSeconds: Number(deadline), feeBps: Number(feeBps) });
      }}
    >
      <div>
        <label className="label">Beneficiary (the other session)</label>
        <p className="input font-mono text-xs break-all opacity-80">{beneficiary}</p>
      </div>
      <div className="grid grid-cols-2 gap-4">
        <div>
          <label className="label">Amount (ADA)</label>
          <input className="input" type="number" min="2" step="1" value={amount} onChange={(e) => setAmount(e.target.value)} required />
        </div>
        <div>
          <label className="label">Fee (bps)</label>
          <input className="input" type="number" min="0" max="10000" value={feeBps} onChange={(e) => setFeeBps(e.target.value)} />
        </div>
      </div>
      <div>
        <label className="label">Deadline (counted from the latest Preprod block)</label>
        <select className="input" value={deadline} onChange={(e) => setDeadline(e.target.value)}>
          <option value="120">2 minutes — quick refund demo</option>
          <option value="300">5 minutes</option>
          <option value="3600">1 hour</option>
          <option value="86400">24 hours</option>
        </select>
      </div>
      <div>
        <label className="label">Journal reference</label>
        <input className="input" maxLength={32} placeholder="manual-release-1" value={journalRef} onChange={(e) => setJournalRef(e.target.value)} />
      </div>
      <button className="btn btn-primary w-full" disabled={busy}>{busy ? "Submitting to Preprod…" : "Lock funds in escrow"}</button>
    </form>
  );
}
