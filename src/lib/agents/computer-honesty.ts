import type { ComputerNetwork } from "./computer-network";

/** The room receives the same network entitlement as the computer planner. */
export function computerHonesty(network: ComputerNetwork = "registries") {
  const openInternet = network === "internet";
  return {
    alwaysOn: false as const,
    openInternet,
    network: openInternet
      ? "Internetzugang"
      : "Nur die Paketquellen PyPI und npm",
    summary:
      "Der Computer schläft zwischen Einsätzen. Dateien in work bleiben bis zu sieben Tage gespeichert. " +
      (openInternet
        ? "Mit deiner Freigabe kann dein Bot Webseiten im Browser lesen."
        : "Nur PyPI und npm sind erreichbar. Der Computer hat kein offenes Internet."),
  };
}
