// Derives the parameterized escrow script address from blueprint/plutus.json.
// Run: node derive-script-addr.mjs
import { readFileSync } from "node:fs";
import { applyParamsToScript, resolveScriptHash, TxBuilder } from "@meshsdk/core";
import { addressToData } from "@contracts-library/meshjs";

const FEE_SINK =
  "addr_test1qzttdu6d96klw8xvme7ctwuv0jg7xns0vm35ksv4l722aupyayzk39uascqj78hynwh3ax5w8ch5n9062k0vpnj3dlpsjt6afz";

const bp = JSON.parse(readFileSync("../blueprint/plutus.json", "utf8"));
const v = bp.validators.find((x) => x.title === "escrow.escrow.spend");
const code = applyParamsToScript(v.compiledCode, [addressToData(FEE_SINK)]);

const builder = new TxBuilder({ network: "preprod", provider: {} });
const addr = builder.scriptAddress({ code, version: "V3" });
console.log("param hash:", resolveScriptHash(code, "V3"));
console.log("script address:", addr);
