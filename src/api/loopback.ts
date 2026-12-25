// Tant qu'aucune authentification n'existe, le service reste sur la boucle locale.
import { lookup } from "node:dns/promises";
import type { Server } from "node:http";
import { BlockList, isIPv4, isIPv6 } from "node:net";
import type { AddressInfo } from "node:net";

const loopback = new BlockList();
loopback.addSubnet("127.0.0.0", 8, "ipv4");
loopback.addAddress("::1", "ipv6");

function isLoopbackHost(host: string): boolean {
  if (host.toLowerCase() === "localhost") return true;
  if (isIPv4(host)) return loopback.check(host, "ipv4");
  return isIPv6(host) && loopback.check(host, "ipv6");
}

/** Vrai si l'adresse d'un client (celle de sa connexion) est sur la boucle locale ; IPv4 portée par IPv6 comprise. */
export function isLoopbackAddress(address: string | undefined): boolean {
  if (!address) return false;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
  const plain = mapped ? mapped[1]! : address;
  return (isIPv4(plain) || isIPv6(plain)) && isLoopbackHost(plain);
}

export function assertLoopbackHost(host: string): void {
  if (isLoopbackHost(host)) return;
  throw new Error(
    `Refus de démarrer sur « ${host} » : tant que l'authentification n'existe pas, ` +
    "le service n'écoute que sur la boucle locale (127.0.0.1, ::1 ou localhost).",
  );
}

/**
 * Vrai si l'en-tête Host désigne cette machine. Une page dont le nom de domaine a été
 * redirigé vers 127.0.0.1 (DNS rebinding) envoie son propre nom et se trouve refusée.
 * Le port n'est pas vérifié : il n'ajoute aucune protection et gênerait un tunnel SSH.
 */
export function isLocalHostHeader(header: string | undefined): boolean {
  const match = /^(?:\[([0-9a-f:.]+)\]|([^:[\]@/]+))(?::\d{1,5})?$/i.exec(header ?? "");
  return match !== null && isLoopbackHost(match[1] ?? match[2]);
}

/** Écoute après vérification de l'adresse, y compris celle que « localhost » désigne réellement. */
export async function listenLoopback(server: Server, host: string, port: number): Promise<string> {
  assertLoopbackHost(host);
  const { address } = await lookup(host);
  assertLoopbackHost(address);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, address, () => {
      server.off("error", reject);
      resolve();
    });
  });
  const bound = server.address() as AddressInfo;
  const name = bound.family === "IPv6" ? `[${bound.address}]` : bound.address;
  return `http://${name}:${bound.port}`;
}
