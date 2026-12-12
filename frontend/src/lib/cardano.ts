/**
 * Utilidades Cardano sin dependencias (solo TypeScript puro).
 *
 * CIP-30 devuelve las direcciones como CBOR en hexadecimal (p. ej. "00a1b2…"),
 * no como Bech32. Este módulo las convierte a `addr_test1…` / `addr1…`, extrae
 * el hash de la clave de pago (PKH) y compara direcciones por PKH, que es lo
 * único que el contrato guarda en el datum (initiator / beneficiary).
 */

// ───────────────────────────── Bech32 (BIP-173) ─────────────────────────────

const CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
const GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];

function polymod(values: number[]): number {
  let chk = 1;
  for (const v of values) {
    const top = chk >>> 25;
    chk = ((chk & 0x1ffffff) << 5) ^ v;
    for (let i = 0; i < 5; i++) if ((top >>> i) & 1) chk ^= GEN[i];
  }
  return chk >>> 0;
}

function hrpExpand(hrp: string): number[] {
  const out: number[] = [];
  for (let i = 0; i < hrp.length; i++) out.push(hrp.charCodeAt(i) >> 5);
  out.push(0);
  for (let i = 0; i < hrp.length; i++) out.push(hrp.charCodeAt(i) & 31);
  return out;
}

function convertBits(data: number[], from: number, to: number, pad: boolean): number[] | null {
  let acc = 0;
  let bits = 0;
  const out: number[] = [];
  const maxv = (1 << to) - 1;
  for (const value of data) {
    if (value < 0 || value >> from !== 0) return null;
    acc = (acc << from) | value;
    bits += from;
    while (bits >= to) {
      bits -= to;
      out.push((acc >> bits) & maxv);
    }
  }
  if (pad) {
    if (bits > 0) out.push((acc << (to - bits)) & maxv);
  } else if (bits >= from || ((acc << (to - bits)) & maxv) !== 0) {
    return null;
  }
  return out;
}

function bech32Encode(hrp: string, bytes: Uint8Array): string {
  const data = convertBits(Array.from(bytes), 8, 5, true)!;
  const mod = polymod([...hrpExpand(hrp), ...data, 0, 0, 0, 0, 0, 0]) ^ 1;
  const checksum = Array.from({ length: 6 }, (_, i) => (mod >>> (5 * (5 - i))) & 31);
  return `${hrp}1${[...data, ...checksum].map((d) => CHARSET[d]).join("")}`;
}

function bech32Decode(str: string): { hrp: string; bytes: Uint8Array } | null {
  const s = str.trim();
  if (s !== s.toLowerCase() && s !== s.toUpperCase()) return null;
  const lower = s.toLowerCase();
  const sep = lower.lastIndexOf("1");
  if (sep < 1 || sep + 7 > lower.length) return null;
  const hrp = lower.slice(0, sep);
  const data: number[] = [];
  for (const c of lower.slice(sep + 1)) {
    const idx = CHARSET.indexOf(c);
    if (idx === -1) return null;
    data.push(idx);
  }
  if (polymod([...hrpExpand(hrp), ...data]) !== 1) return null;
  const bytes = convertBits(data.slice(0, -6), 5, 8, false);
  return bytes ? { hrp, bytes: Uint8Array.from(bytes) } : null;
}

// ─────────────────────────────── Hex helpers ────────────────────────────────

export const isHex = (s: string) => /^[0-9a-fA-F]+$/.test(s) && s.length % 2 === 0;

export function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

// ───────────────────────────── Address parsing ──────────────────────────────

export type AddressKind = "base" | "pointer" | "enterprise" | "reward" | "byron" | "unknown";

export type ParsedAddress = {
  /** Dirección legible (`addr_test1…` / `addr1…`). `null` para Byron (Base58). */
  bech32: string | null;
  /** Bytes de la dirección en hex (formato CIP-30). */
  hex: string;
  kind: AddressKind;
  /** 0 = testnet (Preprod/Preview), 1 = mainnet. */
  networkId: number | null;
  /** Hash de la clave de pago (56 hex). `null` si la credencial de pago es un script. */
  paymentKeyHash: string | null;
  /** Hash de la clave de stake, si es una dirección base con clave de stake. */
  stakeKeyHash: string | null;
};

const KIND_BY_TYPE: Record<number, AddressKind> = {
  0: "base", 1: "base", 2: "base", 3: "base",
  4: "pointer", 5: "pointer",
  6: "enterprise", 7: "enterprise",
  8: "byron",
  14: "reward", 15: "reward",
};

function fromBytes(bytes: Uint8Array): ParsedAddress {
  const header = bytes[0];
  const type = header >> 4;
  const networkNibble = header & 0x0f;
  const kind = KIND_BY_TYPE[type] ?? "unknown";
  const networkId = kind === "byron" || kind === "unknown" ? null : networkNibble;

  let bech32: string | null = null;
  if (kind !== "byron" && kind !== "unknown") {
    const isReward = kind === "reward";
    const hrp = isReward
      ? networkNibble === 1 ? "stake" : "stake_test"
      : networkNibble === 1 ? "addr" : "addr_test";
    bech32 = bech32Encode(hrp, bytes);
  }

  // Tipos 0, 2, 4, 6 → credencial de pago = clave; 1, 3, 5, 7 → script.
  const paymentIsKey = type <= 7 && (type & 1) === 0;
  const paymentKeyHash =
    paymentIsKey && bytes.length >= 29 ? bytesToHex(bytes.slice(1, 29)) : null;
  // Base con clave de stake: tipos 0 y 1.
  const stakeKeyHash =
    (type === 0 || type === 2) && bytes.length >= 57 ? bytesToHex(bytes.slice(29, 57)) : null;

  return { bech32, hex: bytesToHex(bytes), kind, networkId, paymentKeyHash, stakeKeyHash };
}

/** Acepta hex CIP-30 o Bech32. Devuelve `null` si no es una dirección válida. */
export function parseAddress(input: string | null | undefined): ParsedAddress | null {
  const raw = (input ?? "").trim();
  if (!raw) return null;
  if (isHex(raw)) {
    const bytes = hexToBytes(raw);
    return bytes.length >= 29 ? fromBytes(bytes) : null;
  }
  const decoded = bech32Decode(raw);
  return decoded && decoded.bytes.length >= 29 ? fromBytes(decoded.bytes) : null;
}

/** Hex CIP-30 → `addr_test1…` / `addr1…`. Si ya es Bech32 la devuelve igual. */
export function toBech32(address: string | null | undefined): string | null {
  const p = parseAddress(address);
  return p?.bech32 ?? null;
}

/** Hash de la clave de pago (56 hex) de cualquier formato de dirección. */
export function paymentKeyHashOf(address: string | null | undefined): string | null {
  return parseAddress(address)?.paymentKeyHash ?? null;
}

/** `addr_test1qzttd…fzxx`. Pensado para cabecera y menús. */
export function shortAddress(address: string | null | undefined, head = 14, tail = 4): string {
  const a = toBech32(address) ?? (address ?? "");
  return a.length > head + tail + 1 ? `${a.slice(0, head)}…${a.slice(-tail)}` : a;
}

/** Misma identidad on-chain (mismo PKH), aunque una sea base y la otra enterprise. */
export function sameKey(a: string | null | undefined, b: string | null | undefined): boolean {
  const ha = paymentKeyHashOf(a);
  const hb = paymentKeyHashOf(b);
  return ha !== null && ha === hb;
}

/**
 * Dirección enterprise (solo pago) a partir de un PKH. Es la dirección donde el
 * contrato paga Release/Refund, y sirve para mostrar iniciador/beneficiario de
 * un escrow de forma legible aunque el datum solo guarde el hash.
 */
export function enterpriseAddressFromKeyHash(
  paymentKeyHash: string | null | undefined,
  networkId: number | null = 0,
): string | null {
  if (!paymentKeyHash || !/^[0-9a-fA-F]{56}$/.test(paymentKeyHash)) return null;
  const header = (6 << 4) | (networkId === 1 ? 1 : 0);
  return toBech32(header.toString(16).padStart(2, "0") + paymentKeyHash.toLowerCase());
}
