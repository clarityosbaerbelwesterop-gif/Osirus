import { initials } from "@/lib/teams/words";
import { cx } from "../../ui/cx";

/** Who looks after it: a circle and a name, or that nobody does yet. */
export const Person = ({
  name,
  className,
}: {
  name: string | null;
  className?: string;
}) => (
  <p className={cx("team-task-person customer-person", className)}>
    {name === null ? (
      <span className="subtle">Noch niemand</span>
    ) : (
      <>
        <span className="avatar team-avatar-sm" aria-hidden="true">
          {initials(name)}
        </span>
        <span className="wrap-anywhere">{name}</span>
      </>
    )}
  </p>
);
