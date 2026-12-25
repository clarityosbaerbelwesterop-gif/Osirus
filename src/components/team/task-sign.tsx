import {
  Circle,
  CircleCheck,
  CircleDot,
  CircleSlash2,
  type LucideIcon,
} from "lucide-react";
import type { TaskState } from "@/lib/teams/task-types";

const SIGN: Record<TaskState, { icon: LucideIcon; tone: string }> = {
  open: { icon: Circle, tone: "tone-muted" },
  in_progress: { icon: CircleDot, tone: "tone-accent" },
  blocked: { icon: CircleSlash2, tone: "tone-warning" },
  done: { icon: CircleCheck, tone: "tone-success" },
};

/** The sign of a task's state; its name always stands nearby in words. */
export function TaskSign({
  state,
  size = 18,
}: {
  state: TaskState;
  size?: number;
}) {
  const { icon: Icon, tone } = SIGN[state];
  return <Icon size={size} aria-hidden="true" className={tone} />;
}
