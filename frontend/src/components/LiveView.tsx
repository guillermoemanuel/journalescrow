import { LoadingSkeleton } from "./LoadingSkeleton";
import { toast } from "sonner";
import { useCallback, useEffect, useRef, useState } from "react";
import { getPermissions } from "../lib/roles";
import { explorerTx } from "../lib/explorer";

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
const short = (s: string, a = 10, b = 6) =>
  s.length > a + b + 3 ? `${s.slice(0, a)}…${s.slice(-b)}` : s;
const fmt = (n: number) => n.toLocaleString(undefined, { maximumFractionDigits: 3 });

async function api<T = any>(role: LiveRole, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api/live${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { "Content-Type": "application/json", "x-live-role": role },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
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
  const [notice, setNotice] = useState<{ kind: "ok" | "err"; text: string; tx?: string } | null>(
    null,
  );
  const fetchedAt = useRef(Date.now());
  useEffect(() => {
    if (notice) {
      if (notice.kind === "ok") toast.success(notice.text);
      else toast.error(notice.text);
    }
  }, [notice]);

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
      setNotice({ kind: "ok", text: `${label} submitted.`, ...(r.txHash ? { tx: r.txHash } : {}) });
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
        <p className="text-sm text-destructive mb-4 break-words">{fatal}</p>
        <p className="text-xs text-[var(--muted-foreground)] mb-4">
          The Cardano service could not start this Live session. Check its configuration on Render,
          then retry. Connecting a wallet extension does not use the Live session configuration.
        </p>
        <div className="flex gap-2 justify-center">
          <button className="btn btn-primary" onClick={refresh}>
            Retry
          </button>
          <button className="btn btn-secondary" onClick={onExit}>
            Exit live
          </button>
        </div>
      </div>
    );
  }
  if (!status) {
    return <LoadingSkeleton label="Connecting to Preprod…" />;
  }

  const isIni = role === "initiator";

  return (
    <div className="space-y-6">
      {/* Session banner */}
      <div className="rounded-lg border border-success/30 bg-success/10 text-success text-sm px-4 py-2 flex flex-wrap items-center gap-3">
        <span>
          🟢 <strong>LIVE</strong> · {status.network} · Session:{" "}
          <strong>{isIni ? "Initiator (pays)" : "Beneficiary (receives)"}</strong>
        </span>
        <span className="text-xs opacity-80">Real transactions, signed with test wallets.</span>
        <button className="btn btn-secondary text-xs ml-auto" onClick={onExit}>
          Exit session
        </button>
      </div>

      {/* Public-host warning: the demo sessions are shared and unauthenticated. */}
      <div className="rounded-lg border border-warning/40 bg-warning/10 text-warning text-xs px-4 py-2">
        ⚠️ <strong>Public testnet demo.</strong> These Preprod wallets are shared and the sessions
        are not authenticated — anyone on this page can create, release, refund or cancel escrows
        with them. Test ADA only; never send real funds.
      </div>

      {/* Actors */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {(["initiator", "beneficiary"] as LiveRole[]).map((r) => {
          const a = status.actors[r];
          const mineCard = r === role;
          return (
            <div key={r} className={`card ${mineCard ? "border-[var(--primary)]" : ""}`}>
              <div className="flex items-center justify-between mb-1">
                <h3 className="font-semibold capitalize">
                  {r === "initiator" ? "👤 Initiator" : "🎯 Beneficiary"}
                </h3>
                {mineCard && <span className="text-xs text-[var(--primary)]">you</span>}
              </div>
              <p className="text-2xl font-bold">
                {fmt(a.walletAda)} <span className="text-sm font-normal">tADA</span>
              </p>
              <p className="text-xs text-[var(--muted-foreground)]">wallet balance</p>
              <p className="text-xs text-[var(--muted-foreground)] mt-1">
                escrows pay to this address ✓
              </p>
              <p className="text-xs font-mono text-[var(--muted-foreground)] mt-2 break-all">
                {short(a.payoutAddress ?? a.address, 14, 8)}
              </p>
            </div>
          );
        })}
        <div className="card">
          <h3 className="font-semibold mb-1">🏦 Protocol fee sink</h3>
          <p className="text-2xl font-bold">
            {fmt(status.actors.feeSink.walletAda)} <span className="text-sm font-normal">tADA</span>
          </p>
          <p className="text-xs text-[var(--muted-foreground)]">collected fees</p>
          <p className="text-xs font-mono text-[var(--muted-foreground)] mt-2 break-all">
            {short(status.actors.feeSink.address, 14, 8)}
          </p>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex gap-4 border-b border-[var(--border)]">
        {(
          [
            ["escrows", "Escrows"],
            ...(isIni ? [["create", "Create escrow"]] : []),
            ["journal", "Journal"],
          ] as [typeof tab, string][]
        ).map(([id, label]) => (
          <button
            key={id}
            onClick={() => setTab(id)}
            className={`pb-2 text-sm font-medium ${tab === id ? "text-[var(--primary)] border-b-2 border-[var(--primary)]" : "text-[var(--secondary-foreground)]"}`}
          >
            {label}
          </button>
        ))}
        <button className="ml-auto pb-2 text-xs text-[var(--muted-foreground)]" onClick={refresh}>
          ↻ refresh (auto every 6 s)
        </button>
      </div>

      {notice && (
        <div
          className={`p-3 rounded text-sm border ${notice.kind === "ok" ? "bg-success/10 border-success/30 text-success" : "bg-destructive/10 border-destructive/30 text-destructive"}`}
        >
          {notice.text}{" "}
          {notice.tx && (
            <>
              <a
                className="underline"
                href={explorerTx(notice.tx)}
                target="_blank"
                rel="noreferrer"
              >
                View on Cardanoscan ↗
              </a>
              <span className="block text-xs opacity-80 mt-1">
                It takes ~20–40 s for the chain to confirm and the indexer to see it.
              </span>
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
            // Same permission matrix as the real-wallet mode, fed by the session role + server-side key match.
            const perms = getPermissions({
              isInitiator: isIni && e.mine.initiator,
              isBeneficiary: !isIni && e.mine.beneficiary,
              expired,
            });
            // Cancel is dual-auth on-chain and this live session only holds the
            // demo keys: when the escrow pays to an external wallet, nobody
            // here can ever co-sign it (the backend rejects it too).
            const cancelBlocked = perms.isInitiator && !e.mine.beneficiary;
            return (
              <div key={`${e.txHash}#${e.index}`} className="card">
                <div className="flex flex-wrap items-center gap-3 mb-2">
                  <span className="badge badge-active">active</span>
                  <a
                    className="text-sm font-mono text-[var(--muted-foreground)] underline"
                    href={explorerTx(e.txHash)}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {short(e.txHash, 12, 6)} ↗
                  </a>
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
                  {expired
                    ? "expired on-chain (refund available)"
                    : `${Math.ceil(remaining / 1000)} s left`}
                </p>

                {isIni ? (
                  <div className="space-y-2">
                    <div className="flex flex-wrap gap-2">
                      <button
                        className="btn btn-success"
                        disabled={busy !== null || !perms.release.enabled}
                        title={perms.release.reason ?? ""}
                        onClick={() => run("Release", "/release", { txHash: e.txHash })}
                      >
                        🚀 Release
                      </button>
                      <button
                        className="btn btn-warning"
                        disabled={busy !== null || !perms.refund.enabled}
                        title={perms.refund.reason ?? ""}
                        onClick={() => run("Refund", "/refund", { txHash: e.txHash })}
                      >
                        ⏰ Refund{expired ? "" : " (locked)"}
                      </button>
                      <button
                        className="btn btn-danger"
                        disabled={
                          busy !== null ||
                          e.cancelRequested ||
                          !perms.cancel.enabled ||
                          cancelBlocked
                        }
                        title={
                          cancelBlocked
                            ? "Cancel needs the beneficiary's co-signature — this escrow pays to an external wallet this session doesn't control."
                            : e.cancelRequested
                              ? "Waiting for the beneficiary session to co-sign."
                              : (perms.cancel.reason ?? "")
                        }
                        onClick={() =>
                          run("Cancel request", "/cancel/request", { txHash: e.txHash })
                        }
                      >
                        🤝{" "}
                        {e.cancelRequested
                          ? "Cancel requested — waiting for beneficiary"
                          : "Request cancel"}
                      </button>
                    </div>
                    {cancelBlocked && (
                      <p className="text-xs text-warning/90 bg-warning/10 border border-warning/30 rounded px-3 py-2">
                        🤝 Cancel needs both parties' signatures on-chain. This escrow pays to an
                        external wallet, so this session can't co-sign a cancel — only that wallet
                        can, from its own (CIP-30) wallet. Release works now; Refund becomes
                        available after the deadline.
                      </p>
                    )}
                  </div>
                ) : e.cancelRequested && perms.cancel.enabled ? (
                  <div className="flex items-center gap-3 p-3 rounded bg-warning/10 border border-warning/30">
                    <span className="text-sm text-warning">
                      The initiator asked to cancel this escrow. Your co-signature is required.
                    </span>
                    <button
                      className="btn btn-danger ml-auto"
                      disabled={busy !== null}
                      onClick={() =>
                        run("Cancel (co-sign)", "/cancel/approve", { txHash: e.txHash })
                      }
                    >
                      ✍️ Approve & co-sign
                    </button>
                  </div>
                ) : (
                  <p className="text-xs text-[var(--muted-foreground)]">
                    {e.mine.beneficiary
                      ? "Waiting on the initiator (release, refund after deadline, or cancel)."
                      : "You are not the beneficiary of this escrow (it was created for a different key)."}
                  </p>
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
          {events.length === 0 && (
            <div className="card text-center text-[var(--secondary-foreground)]">
              No events yet.
            </div>
          )}
          {events.map((ev) => (
            <div key={ev.id} className="card py-3 flex flex-wrap items-center gap-3 text-sm">
              <span className="text-[var(--muted-foreground)] text-xs">
                {new Date(ev.ts).toLocaleTimeString()}
              </span>
              <span>{EVENT_LABEL[ev.type] ?? ev.type}</span>
              {ev.lovelace !== undefined && (
                <span className="font-semibold">{fmt(ev.lovelace / 1e6)} ADA</span>
              )}
              {ev.note && <span className="text-[var(--secondary-foreground)]">“{ev.note}”</span>}
              <span className="text-xs text-[var(--muted-foreground)]">by {ev.actor}</span>
              {ev.type !== "cancel_requested" && (
                <a
                  className="ml-auto text-xs underline text-[var(--primary)]"
                  href={explorerTx(ev.txHash)}
                  target="_blank"
                  rel="noreferrer"
                >
                  Cardanoscan ↗
                </a>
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
  onSubmit: (body: {
    beneficiary: string;
    journalRef: string;
    amountAda: number;
    deadlineSeconds: number;
    feeBps: number;
  }) => void;
}) {
  const [journalRef, setJournalRef] = useState("");
  const [amount, setAmount] = useState("10");
  const [deadline, setDeadline] = useState("3600");
  const [feeBps, setFeeBps] = useState("25");
  const [beneficiaryAddr, setBeneficiaryAddr] = useState(
    beneficiary ||
      "addr_test1qp8lq826q84wsnhklqg3e4a4mprc3uhkdqp75r9fy4pddgq6z4mj2l4g5vtp58r4htfy00nd3ugyr6mpux20qlvwfnzsp49r07",
  );
  const [beneficiaryError, setBeneficiaryError] = useState<string | null>(null);

  const handleBeneficiaryChange = (value: string) => {
    setBeneficiaryAddr(value);
    if (value.trim()) {
      const addr = value.trim();
      if (!/^(addr_test1|addr1|addr_shared1)/.test(addr)) {
        setBeneficiaryError(
          "Invalid address format. Expected a Cardano payment address (addr_test1... or addr1...)",
        );
      } else if (addr.startsWith("stake_")) {
        setBeneficiaryError(
          "Stake addresses are not valid as escrow beneficiaries. Use a payment address (addr_...)",
        );
      } else {
        const separatorIdx = addr.indexOf("1", addr.length > 4 ? 4 : 0);
        if (separatorIdx <= 0) setBeneficiaryError("Malformed address: missing checksum separator");
        else {
          const dataPart = addr.slice(separatorIdx + 1);
          if (dataPart.length < 32) setBeneficiaryError("Malformed address: too short");
          else if (!/^[qpzry9x8gf2tvdw0s3jn54khce6mua7l]+$/.test(dataPart)) {
            setBeneficiaryError(
              "Invalid character in address. Allowed alphabet: qpzry9x8gf2tvdw0s3jn54khce6mua7l (note: no 'b', 'i', 'o' or '1' in the data part)",
            );
          } else {
            setBeneficiaryError(null);
          }
        }
      }
    } else {
      setBeneficiaryError(null);
    }
  };

  return (
    <form
      className="card max-w-lg space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit({
          beneficiary: beneficiaryAddr,
          journalRef: journalRef || "journal-escrow",
          amountAda: Number(amount),
          deadlineSeconds: Number(deadline),
          feeBps: Number(feeBps),
        });
      }}
    >
      <div>
        <label className="label">Beneficiary Address (the other session)</label>
        <input
          type="text"
          className={`input ${beneficiaryError ? "border-destructive focus:border-destructive" : ""}`}
          placeholder="addr_test1... or addr1..."
          value={beneficiaryAddr}
          onChange={(e) => handleBeneficiaryChange(e.target.value)}
          required
        />
        {beneficiaryError && <p className="mt-1 text-xs text-destructive">{beneficiaryError}</p>}
      </div>
      <div className="grid grid-cols-2 gap-4">
        <div>
          <label className="label">Amount (ADA)</label>
          <input
            className="input"
            type="number"
            min="2"
            step="1"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            required
          />
        </div>
        <div>
          <label className="label">Fee (bps)</label>
          <input
            className="input"
            type="number"
            min="0"
            max="10000"
            value={feeBps}
            onChange={(e) => setFeeBps(e.target.value)}
          />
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
        <input
          className="input"
          maxLength={32}
          placeholder="manual-release-1"
          value={journalRef}
          onChange={(e) => setJournalRef(e.target.value)}
        />
      </div>
      <button className="btn btn-primary w-full" disabled={busy}>
        {busy ? "Submitting to Preprod…" : "Lock funds in escrow"}
      </button>
    </form>
  );
}
