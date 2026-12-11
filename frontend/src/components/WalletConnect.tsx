import { useState, useContext } from "react";
import { WalletContext } from "../App";

const WALLETS = [
  { id: "eternl", name: "Eternl", icon: "🏛️" },
  { id: "lace", name: "Lace", icon: "🟥" },
  { id: "nami", name: "Nami", icon: "🦊" },
  { id: "flint", name: "Flint", icon: "🔥" },
  { id: "yoroi", name: "Yoroi", icon: "🔷" },
];

export function WalletConnect() {
  const { connected, address, connect, disconnect } = useContext(WalletContext);
  const [showDropdown, setShowDropdown] = useState(false);

  if (connected && address) {
    return (
      <div className="relative">
        <button
          onClick={() => setShowDropdown(!showDropdown)}
          className="btn btn-secondary"
        >
          <span className="w-2 h-2 rounded-full bg-green-400" />
          {address.slice(0, 8)}...{address.slice(-6)}
        </button>
        {showDropdown && (
          <div className="absolute right-0 top-full mt-2 w-48 card py-2 z-50">
            <div className="px-3 py-2 text-xs text-[var(--muted-foreground)] font-mono break-all">
              {address}
            </div>
            <hr className="border-[var(--border)] my-1" />
            <button
              onClick={() => {
                disconnect();
                setShowDropdown(false);
              }}
              className="w-full text-left px-3 py-2 text-sm hover:bg-[var(--accent)] rounded"
            >
              Disconnect
            </button>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="relative">
      <button
        onClick={() => setShowDropdown(!showDropdown)}
        className="btn btn-primary"
      >
        Connect Wallet
      </button>
      {showDropdown && (
        <div className="absolute right-0 top-full mt-2 w-56 card py-2 z-50">
          {WALLETS.map((w) => (
            <button
              key={w.id}
              onClick={async () => {
                try {
                  await connect(w.id);
                  setShowDropdown(false);
                } catch (e) {
                  console.error("Failed to connect:", e);
                }
              }}
              className="w-full text-left px-3 py-2 text-sm hover:bg-[var(--accent)] rounded flex items-center gap-2"
            >
              <span>{w.icon}</span>
              {w.name}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}