import { guardWrite, json } from "@/lib/product/api";
import { ADMINS_ONLY, refuse, workingTeam } from "@/lib/teams/api";
import { CUSTOMER_REFUSED } from "@/lib/teams/customer-api";
import {
  columnsProblem,
  MOST_BYTES,
  openCustomerFile,
  readCustomers,
} from "@/lib/teams/customer-file";
import { importCustomers } from "@/lib/teams/customer-import";
import { importSchema } from "@/lib/teams/customer-input";
import { canManage } from "@/lib/teams/types";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 120;

const not = (problem: string) => refuse(400, "invalid_file", problem);

/**
 * Take in a file of customers. The browser has shown what will come of it;
 * here the same text is read again, so nothing depends on the browser.
 */
export async function POST(request: Request) {
  const guard = await guardWrite(request, {
    schema: importSchema,
    route: "teams.customers.import",
    limit: 10,
    maxBytes: MOST_BYTES,
  });
  if (!guard.ok) return guard.response;
  const { identity, body } = guard;
  const found = await workingTeam(identity.userId);
  if (!found.ok) return found.response;
  if (!canManage(found.team.me.role)) return ADMINS_ONLY();

  const file = openCustomerFile(body.text);
  if ("problem" in file) return not(file.problem);
  const problem = columnsProblem(body.columns);
  if (problem) return not(problem);
  const { customers, errors } = readCustomers(file, body.columns);
  const [first] = errors;
  if (first) return not(`Zeile ${first.line}: ${first.text}`);
  if (!body.state && customers.some((customer) => !customer.state))
    return not("Wähl noch, welchen Stand die neuen Kunden bekommen.");

  const done = await importCustomers(identity.userId, { ...body, customers });
  if ("refused" in done) return CUSTOMER_REFUSED[done.refused]();
  return json(done, done.now ? 201 : 200);
}
