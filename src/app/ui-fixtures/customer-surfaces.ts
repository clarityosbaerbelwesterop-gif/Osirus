/** The previews of the team's customers (customer-fixtures.tsx). */
export const CUSTOMER_SURFACES = [
  "customers",
  "customers-empty",
  "customer-idle",
  "customer",
  "customer-private",
  "customer-task",
  "customer-files",
  "deals",
  "deals-empty",
] as const;
export type CustomerSurface = (typeof CUSTOMER_SURFACES)[number];

export const isCustomerSurface = (
  surface: string,
): surface is CustomerSurface =>
  (CUSTOMER_SURFACES as readonly string[]).includes(surface);
