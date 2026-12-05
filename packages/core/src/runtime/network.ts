import os from "node:os";

/** IPv4 addresses of this machine on its networks (Wi-Fi, Ethernet), excluding loopback. */
export function lanAddresses(): string[] {
  const out: string[] = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list ?? []) if (a.family === "IPv4" && !a.internal) out.push(a.address);
  }
  return out;
}
