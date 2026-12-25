import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import type { Team } from "./customer-selects";
import { FileExport } from "./file-export";
import { FileImport } from "./file-import";
import { customersHref } from "./views";

/** Customers in from a file, and out into one. For lead and admins. */
export const CustomerFiles = ({
  team,
  mayWork,
}: {
  team: Team;
  mayWork: boolean;
}) => (
  <div className="team-tasks team-customers">
    <p>
      <Link
        className="team-back"
        href={customersHref({ mine: false, state: null })}
      >
        <ArrowLeft size={14} aria-hidden="true" />
        Zu den Kunden
      </Link>
    </p>
    <h2 className="sr-only">Import und Export</h2>
    {mayWork ? <FileImport team={team} /> : null}
    <FileExport />
  </div>
);
