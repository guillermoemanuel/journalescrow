/** Enlace a la tx en el explorador de la testnet (Preprod). */
export const explorerTx = (txHash: string) =>
  `https://preprod.cardanoscan.io/transaction/${txHash}`;

/** Texto mono recortado por ambos extremos (`abc123…def456`). */
export const short = (s: string, a = 10, b = 6) =>
  s.length > a + b + 3 ? `${s.slice(0, a)}…${s.slice(-b)}` : s;

/** Lovelace → ADA con hasta 3 decimales, separados por el locale. */
export const fmtAda = (lovelace: number | string) =>
  (Number(lovelace) / 1_000_000).toLocaleString(undefined, { maximumFractionDigits: 3 });
