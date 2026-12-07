// Every open SOL, ETH and BTC position on Jupiter Perps, read from Solana mainnet (program PERPHjGBq...).
// getProgramAccountsV2 (Helius) pages through all Position accounts (216 bytes); open = sizeUsd > 0.
// Usage: HELIUS_API_KEY=... node scripts/jup-scan.mjs > out.json
export const PROGRAM = "PERPHjGBqRHArX4DySjwM6UJHiR3sWAatqfdBS2qQJu";
export const CUSTODY = { "7xS2gz2bTp3fwCC7knJvUWTEU9Tycczu6VhJYKgi1wdz": "SOL", "AQCGyheWPLeo6Qp9WpYS9m3Qj479t7R636N9ey1rEjEn": "ETH", "5Pv3gM9JrFFH883SWAhvJC9RPYmo8UNxuFtv5bMMALkm": "BTC" };
const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
export function b58(bytes) {
  let n = 0n; for (const b of bytes) n = n * 256n + BigInt(b);
  let s = ""; while (n > 0n) { s = B58[Number(n % 58n)] + s; n /= 58n; }
  for (const b of bytes) { if (b === 0) s = "1" + s; else break; }
  return s;
}
const u64 = (b, o) => { let v = 0n; for (let i = 7; i >= 0; i--) v = (v << 8n) | BigInt(b[o + i]); return v; };
const u128 = (b, o) => (u64(b, o + 8) << 64n) | u64(b, o);
export const i64 = (b, o) => { const v = u64(b, o); return v >= 1n << 63n ? v - (1n << 64n) : v; };

/** Decode a Position account slice that starts at byte 8 (owner) and is 193 bytes long (through cumulativeInterestSnapshot). */
export function decodeSlice(pubkey, b) {
  const custody = b58(b.subarray(64, 96)), collCustody = b58(b.subarray(96, 128));
  return {
    pubkey, owner: b58(b.subarray(0, 32)), asset: CUSTODY[custody] || null, custody, collateralCustody: collCustody,
    openTime: Number(i64(b, 128)), updateTime: Number(i64(b, 136)), side: b[144] === 1 ? "long" : b[144] === 2 ? "short" : null,
    entry: Number(u64(b, 145)) / 1e6, sizeUsd: Number(u64(b, 153)) / 1e6, collateralUsd: Number(u64(b, 161)) / 1e6,
    sizeRaw: Number(u64(b, 153)), cumSnap: b.length >= 193 ? Number(u128(b, 177)) : null,
  };
}

export async function rpc(url, method, params) {
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), signal: AbortSignal.timeout(90000) });
      const j = await r.json();
      if (j.error) throw new Error(method + ": " + JSON.stringify(j.error));
      return j.result;
    } catch (e) { if (i >= 3) throw e; await new Promise((s) => setTimeout(s, 1500 * (i + 1))); }
  }
}

export async function scan(url, log = () => {}) {
  const open = []; let key = null, pages = 0, total = 0;
  do {
    const res = await rpc(url, "getProgramAccountsV2", [PROGRAM, { encoding: "base64", filters: [{ dataSize: 216 }], dataSlice: { offset: 8, length: 193 }, limit: 10000, ...(key ? { paginationKey: key } : {}) }]);
    for (const a of res.accounts) {
      const b = Buffer.from(a.account.data[0], "base64");
      if (u64(b, 153) === 0n) continue;
      const p = decodeSlice(a.pubkey, b);
      if (p.asset && p.side) open.push(p);
    }
    total += res.accounts.length; pages++; key = res.paginationKey; log(`page ${pages}: ${total} accounts, ${open.length} open`);
  } while (key);
  return { at: new Date().toISOString(), accounts: total, positions: open };
}

if (import.meta.url === "file://" + process.argv[1]) {
  const url = `https://mainnet.helius-rpc.com/?api-key=${process.env.HELIUS_API_KEY}`;
  scan(url, (m) => console.error(m)).then((r) => process.stdout.write(JSON.stringify(r)));
}
