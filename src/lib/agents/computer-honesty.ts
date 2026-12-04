/**
 * What a bot's cloud computer actually is. The panel shows this so it is
 * never described as an always-on desktop with open internet.
 *
 * The machine is the existing Vercel Sandbox: it sleeps until a command
 * wakes it, keeps files in work, and may reach only PyPI and npm. A general
 * network or a machine that stays awake needs paid infrastructure this
 * deployment does not add.
 */
export function computerHonesty() {
  return {
    alwaysOn: false as const,
    openInternet: false as const,
    network: "Nur die Paketquellen PyPI und npm",
    summary:
      "Linux-Sandbox mit Python, Node, pip und npm. Sie schläft, bis ein Befehl sie weckt, und ist kein dauerhaft laufender Desktop. Dateien im Ordner work bleiben zwischen Gesprächen. Laufende Prozesse enden, wenn sie einschläft. Ausgehendes Netz nur zu PyPI und npm, kein offenes Internet.",
  };
}
