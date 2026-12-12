import { paymentKeyHashOf } from "./cardano";

/** Escrow activo tal como lo devuelve el BFF (`GET /api/escrows`) con sus términos decodificados. */
export type EscrowSummary = {
  txHash: string;
  index: number;
  lovelace: number;
  /** POSIX ms. 0 = refund deshabilitado. `null` si el datum no se pudo decodificar. */
  deadlineMs: number | null;
  feeBps: number | null;
  journalRef: string | null;
  /** PKH (56 hex) guardados en el datum. */
  initiatorHash: string | null;
  beneficiaryHash: string | null;
  /** Dirección bech32 completa (base) donde se paga a cada parte (Option B). */
  initiatorPayout: string | null;
  beneficiaryPayout: string | null;
};

export type EscrowRole = "initiator" | "beneficiary" | "both" | "observer";

export type Permission = {
  enabled: boolean;
  /** Por qué está deshabilitado (tooltip / texto auxiliar). */
  reason?: string;
  /** Aviso con la acción habilitada. */
  note?: string;
};

export type EscrowPermissions = {
  role: EscrowRole;
  isInitiator: boolean;
  isBeneficiary: boolean;
  release: Permission;
  refund: Permission;
  cancel: Permission;
};

/**
 * Compara por PKH (no por string) las claves de la wallet conectada contra las
 * del escrow. `ownedKeyHashes` incluye todas las direcciones de la wallet
 * (usadas, de cambio y sin usar) porque una wallet HD tiene una clave por dirección.
 */
export function resolveRole(
  ownedKeyHashes: readonly string[],
  initiatorHash: string | null | undefined,
  beneficiaryHash: string | null | undefined,
): { role: EscrowRole; isInitiator: boolean; isBeneficiary: boolean } {
  const owned = new Set(ownedKeyHashes.map((h) => h.toLowerCase()));
  const isInitiator = !!initiatorHash && owned.has(initiatorHash.toLowerCase());
  const isBeneficiary = !!beneficiaryHash && owned.has(beneficiaryHash.toLowerCase());
  const role: EscrowRole =
    isInitiator && isBeneficiary ? "both" : isInitiator ? "initiator" : isBeneficiary ? "beneficiary" : "observer";
  return { role, isInitiator, isBeneficiary };
}

/** Atajo: ¿esta dirección (hex o bech32) es la clave de pago guardada en el escrow? */
export const addressMatchesHash = (address: string | null | undefined, hash: string | null | undefined) =>
  !!hash && paymentKeyHashOf(address) === hash.toLowerCase();

/**
 * Matriz de permisos (misma regla que el validador on-chain):
 *  - release → firma el iniciador.
 *  - refund  → vuelve al iniciador; solo tras el deadline (deadline 0 = deshabilitado).
 *  - cancel  → exige las dos firmas; cualquiera de las dos partes puede iniciarlo.
 */
export function getPermissions(args: {
  isInitiator: boolean;
  isBeneficiary: boolean;
  /** `Date.now() >= deadlineMs` (o la hora del último bloque en Live). */
  expired: boolean;
  /** `deadlineMs === 0` */
  refundDisabled?: boolean;
}): EscrowPermissions {
  const { isInitiator, isBeneficiary, expired, refundDisabled = false } = args;
  const role: EscrowRole =
    isInitiator && isBeneficiary ? "both" : isInitiator ? "initiator" : isBeneficiary ? "beneficiary" : "observer";

  const release: Permission = isInitiator
    ? { enabled: true }
    : { enabled: false, reason: "Only the initiator can release the funds." };

  const refund: Permission = !isInitiator
    ? { enabled: false, reason: "Only the initiator receives the refund." }
    : refundDisabled
      ? { enabled: false, reason: "Refund is disabled for this escrow (no deadline)." }
      : !expired
        ? { enabled: false, reason: "Available only after the deadline." }
        : { enabled: true };

  const cancel: Permission =
    isInitiator || isBeneficiary
      ? isInitiator && isBeneficiary
        ? { enabled: true }
        : { enabled: true, note: "Cancel needs both signatures — the other party must co-sign." }
      : { enabled: false, reason: "Only the initiator or the beneficiary can cancel." };

  return { role, isInitiator, isBeneficiary, release, refund, cancel };
}

export const ROLE_LABEL: Record<EscrowRole, string> = {
  initiator: "You are the initiator",
  beneficiary: "You are the beneficiary",
  both: "You are initiator & beneficiary",
  observer: "You are not part of this escrow",
};
