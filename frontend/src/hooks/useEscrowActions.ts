import { useCallback, useEffect, useMemo, useState } from "react";
import { useWallet } from "../context/WalletContext";
import {
  getPermissions,
  resolveRole,
  type EscrowPermissions,
  type EscrowSummary,
} from "../lib/roles";

export type ActionType = "release" | "refund" | "cancel";
export type ActionStatus = "idle" | "building" | "success" | "error";

/** Pedido de cancel aparcado en el BFF a la espera de la contrafirma. */
export type PendingCancel = { txHash: string; tx: string; witnessSet: string; requestedByHash: string };

export type UseEscrowActionsOptions = {
  /**
   * Estado del pedido de cancel de este escrow. Cuando se omite, el hook lo
   * consulta él mismo cada 4 s (la vista de detalle); el Dashboard ya tiene la
   * lista completa y la pasa de afuera para no duplicar requests por fila.
   */
  pending?: PendingCancel | null;
  /** Se llama con el hash de una tx enviada (release / refund / co-sign). */
  onSubmitted?: (txHash: string, action: ActionType) => void;
};

export type EscrowActionsState = {
  action: ActionType | null;
  status: ActionStatus;
  txHash: string;
  error: string;
  /** Aviso no fatal p. ej. "Cancel requested — waiting for the other party". */
  notice: string;
  pending: PendingCancel | null;
  /** `Date.now()` refrescado cada 5 s (para re-evaluar el deadline). */
  now: number;
  busy: boolean;
  perms: EscrowPermissions;
  sameWallet: boolean;
  pendingMine: boolean;
  pendingFromOther: boolean;
  handleAction: (type: ActionType) => Promise<void>;
  withdrawRequest: () => Promise<void>;
  reset: () => void;
};

/**
 * Toda la lógica de acción de un escrow (build → sign → submit en el BFF y
 * en la wallet), compartida por el detalle ampliado (`EscrowActions`) y por
 * los botones por fila del Dashboard. El estado vive aquí; cada componente
 * decide qué pintar con él.
 */
export function useEscrowActions(
  escrow: EscrowSummary,
  options: UseEscrowActionsOptions = {},
): EscrowActionsState {
  const { pending: pendingProp, onSubmitted } = options;
  const {
    ownedKeyHashes,
    connectedAddress,
    signTx,
    signTxWitness,
    assembleTx,
    submitTx,
    getUtxos,
    getChangeAddress,
  } = useWallet();

  // Mismo "wallet shim" que arma App: solo dirección + CIP-30 para firmar.
  const wallet = useMemo(
    () => ({
      getUsedAddresses: async () => [connectedAddress!],
      signTx,
      signTxWitness,
      assembleTx,
      submitTx,
      getUtxos,
      getChangeAddress,
    }),
    [connectedAddress, signTx, signTxWitness, assembleTx, submitTx, getUtxos, getChangeAddress],
  );

  const watchPending = pendingProp === undefined;
  const [ownPending, setOwnPending] = useState<PendingCancel | null>(null);
  const pending = watchPending ? ownPending : pendingProp;

  const [action, setAction] = useState<ActionType | null>(null);
  const [status, setStatus] = useState<ActionStatus>("idle");
  const [txHash, setTxHash] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const loadPending = useCallback(async () => {
    try {
      const res = await fetch(`/api/escrows/cancel/pending?txHash=${escrow.txHash}`);
      const data = await res.json();
      setOwnPending(data.pending ?? null);
    } catch {
      /* keep last known state */
    }
  }, [escrow.txHash]);

  useEffect(() => {
    if (!watchPending) return;
    loadPending();
    const id = setInterval(loadPending, 4000);
    return () => clearInterval(id);
  }, [watchPending, loadPending]);

  // Re-evaluate "expired" without needing a reload.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(id);
  }, []);

  // Role matrix: connected wallet keys vs. the keys stored in the escrow datum.
  const perms = useMemo(() => {
    const r = resolveRole(ownedKeyHashes, escrow.initiatorHash, escrow.beneficiaryHash);
    return getPermissions({
      isInitiator: r.isInitiator,
      isBeneficiary: r.isBeneficiary,
      expired: escrow.deadlineMs !== null && escrow.deadlineMs > 0 && now >= escrow.deadlineMs,
      refundDisabled: escrow.deadlineMs === 0,
    });
  }, [ownedKeyHashes, escrow, now]);

  const sameWallet = perms.isInitiator && perms.isBeneficiary;
  const myHash = perms.isInitiator ? escrow.initiatorHash : escrow.beneficiaryHash;
  const pendingMine = !!pending && ownedKeyHashes.includes(pending.requestedByHash);
  const pendingFromOther = !!pending && !pendingMine;

  // Build the cancel tx (paid by this wallet).
  const buildCancelTx = async (): Promise<string> => {
    const [usedAddress] = await wallet.getUsedAddresses();
    const address = await wallet.getChangeAddress().catch(() => usedAddress);
    const response = await fetch("/api/escrows/cancel", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ txHash: escrow.txHash, outputIndex: escrow.index, address }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Failed to build cancel transaction");
    return result.tx as string;
  };

  const withdrawRequest = async () => {
    await fetch(`/api/escrows/cancel/pending/${escrow.txHash}`, { method: "DELETE" }).catch(() => {});
    setOwnPending(null);
    setNotice("");
  };

  // Two different wallets: first party requests, second party approves and submits.
  const handleTwoPartyCancel = async () => {
    setAction("cancel");
    setStatus("building");
    setError("");
    setNotice("");
    try {
      if (pendingFromOther && pending) {
        // Approve: add my signature on top of the requester's, then submit.
        const mine = await wallet.signTxWitness(pending.tx, true);
        const withFirst = await wallet.assembleTx(pending.tx, pending.witnessSet);
        const full = await wallet.assembleTx(withFirst, mine);
        const txId = await wallet.submitTx(full);
        await withdrawRequest();
        setTxHash(txId);
        setStatus("success");
        onSubmitted?.(txId, "cancel");
      } else {
        // Request: build, sign my part, park it for the other party.
        if (!myHash) throw new Error("Could not determine your key for this escrow");
        const tx = await buildCancelTx();
        const witnessSet = await wallet.signTxWitness(tx, true);
        const res = await fetch("/api/escrows/cancel/pending", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ txHash: escrow.txHash, tx, witnessSet, requestedByHash: myHash }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || "Failed to save the cancel request");
        setOwnPending(data.pending);
        setNotice(
          "Cancel requested. The other party will see an approve button as soon as they open this escrow.",
        );
        setStatus("idle");
      }
    } catch (err: any) {
      console.error("cancel failed:", err);
      setError(err.message || "Transaction failed");
      setStatus("error");
    }
  };

  const handleAction = async (type: ActionType) => {
    if (!perms[type].enabled) return;
    if (type === "cancel" && !sameWallet) return handleTwoPartyCancel();
    setAction(type);
    setStatus("building");
    setError("");
    setNotice("");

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
      onSubmitted?.(txId, type);
    } catch (err: any) {
      console.error(`${type} failed:`, err);
      setError(err.message || "Transaction failed");
      setStatus("error");
    }
  };

  const reset = useCallback(() => {
    setAction(null);
    setStatus("idle");
    setTxHash("");
    setError("");
    setNotice("");
  }, []);

  return {
    action,
    status,
    txHash,
    error,
    notice,
    pending,
    now,
    busy: status === "building",
    perms,
    sameWallet,
    pendingMine,
    pendingFromOther,
    handleAction,
    withdrawRequest,
    reset,
  };
}
