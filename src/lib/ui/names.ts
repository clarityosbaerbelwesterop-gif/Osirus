/** "Ada Lovelace" is greeted as Ada; a single name stays as it is. */
export function firstName(name: string | null | undefined) {
  return name?.trim().split(/\s+/)[0] ?? "";
}
