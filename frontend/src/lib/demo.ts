import { parseAddress } from "./cardano";

/**
 * Dirección Preprod de PRUEBA para el beneficiario en modo Demo.
 *
 * - Sirve para probar `release` / `cancel` sin tener que fondear una segunda billetera.
 * - Es un placeholder válido (Bech32 correcto) cuya clave nadie controla: lo que se
 *   envíe ahí en Preprod no se recupera. Para que coincida con tu beneficiario real
 *   de Live, pega su dirección en `VITE_DEMO_BENEFICIARY_ADDRESS` (frontend/.env)
 *   o reemplaza el literal de abajo.
 */
const FALLBACK = "addr_test1vp4qwhetkv4hullkm2pxjeqtxx0t6z68rqqqxz2qdde998gm652rg";

const fromEnv = (import.meta.env.VITE_DEMO_BENEFICIARY_ADDRESS as string | undefined)?.trim();

// Default beneficiary for demo/live mode - can be overridden via VITE_DEMO_BENEFICIARY_ADDRESS
const DEFAULT_BENEFICIARY = "addr_test1qp8lq826q84wsnhklqg3e4a4mprc3uhkdqp75r9fy4pddgq6z4mj2l4g5vtp58r4htfy00nd3ugyr6mpux20qlvwfnzsp49r07";

export const DEMO_BENEFICIARY_ADDRESS: string =
  fromEnv && parseAddress(fromEnv)?.paymentKeyHash ? fromEnv : FALLBACK;

export { DEFAULT_BENEFICIARY };