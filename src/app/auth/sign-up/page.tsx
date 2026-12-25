import { redirect } from "next/navigation";
import { carry, wayOn, wayOnNote } from "@/lib/product/way-on";
import { signedIn } from "../signed-in";
import { SignUpForm } from "./sign-up-form";

export default async function SignUpPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const way = wayOn(await searchParams);
  if (await signedIn()) redirect(carry("/app", way));
  return <SignUpForm way={way?.query} note={wayOnNote(way)} />;
}
