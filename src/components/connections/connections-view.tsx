import type { McpServerView, ServiceTile } from "@/lib/connectors/mcp-types";
import { GithubCard, type GithubCardData } from "./github-card";
import { McpManager } from "./mcp-manager";
import { PlatformCard, type PlatformCardData } from "./platform-card";
import { Services, type SignInOutcome } from "./services";
import { WebhooksCard, type WebhookEndpointData } from "./webhooks-card";

export function ConnectionsView({
  github,
  mcp,
  services = [],
  outcome,
  platforms = [],
  webhooks = { endpoints: [], available: false },
}: {
  github: GithubCardData;
  mcp: { servers: McpServerView[]; available: boolean };
  services?: ServiceTile[];
  /** What came of a sign-in the person has just returned from. */
  outcome?: SignInOutcome;
  platforms?: PlatformCardData[];
  webhooks?: { endpoints: WebhookEndpointData[]; available: boolean };
}) {
  return (
    <>
      <section className="section" aria-labelledby="services-heading">
        <div>
          <h2 className="section-title" id="services-heading">
            Dienste
          </h2>
          <p className="section-lede">
            Tippe auf einen Dienst und melde dich dort an. Danach arbeiten deine
            Bots damit, in deinem Namen und nur für dich. Was sie nach außen
            tun, gibst du vorher frei.
          </p>
        </div>
        <Services
          tiles={services}
          servers={mcp.servers.filter((server) => server.personal)}
          outcome={outcome}
        />
      </section>
      <section className="section" aria-labelledby="code-heading">
        <h2 className="section-title" id="code-heading">
          Code
        </h2>
        <GithubCard data={github} />
      </section>
      <section className="section" aria-labelledby="mcp-heading">
        <div>
          <h2 className="section-title" id="mcp-heading">
            Erweitert: MCP-Server
          </h2>
          <p className="section-lede">
            Eigene Server mit einem festen Token, für alle in diesem
            Arbeitsbereich. Du entscheidest, welche Werkzeuge Osirus nutzen
            darf.
          </p>
        </div>
        <McpManager
          servers={mcp.servers.filter((server) => !server.personal)}
          available={mcp.available}
        />
      </section>
      <section className="section" aria-labelledby="platforms-heading">
        <div>
          <h2 className="section-title" id="platforms-heading">
            Plattformen
          </h2>
          <p className="section-lede">
            Lesezugriff auf dein Hosting und deine Datenbanken, über ein Token,
            das du hinzufügst. Osirus listet auf, was dort ist; es deployt
            nichts und ändert nichts auf diesen Plattformen.
          </p>
        </div>
        <div className="conn-grid">
          {platforms.map((platform) => (
            <PlatformCard key={platform.id} data={platform} />
          ))}
        </div>
      </section>
      <section className="section" aria-labelledby="webhooks-heading">
        <div>
          <h2 className="section-title" id="webhooks-heading">
            Webhooks
          </h2>
          <p className="section-lede">
            Signierte Ereignisse von GitHub, Vercel oder deinen eigenen
            Systemen, die Automationen starten: ein Push, ein fehlgeschlagener
            CI-Lauf, ein Deployment, ein Datenbank-Ereignis. Unsignierte oder
            wiederholte Zustellungen werden abgelehnt.
          </p>
        </div>
        <WebhooksCard
          endpoints={webhooks.endpoints}
          available={webhooks.available}
          githubWritable={github.scopes.includes("repo:write")}
        />
      </section>
    </>
  );
}
