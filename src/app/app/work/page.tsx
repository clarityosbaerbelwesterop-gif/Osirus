import type { Route } from "next";
import { redirect } from "next/navigation";

// Work belonged to the Rouge Agent, which left the product on 2026-11-30.
// An old bookmark opens Agents.
export default async function WorkPage() {
  redirect("/app" as Route);
}
