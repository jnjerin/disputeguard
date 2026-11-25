/**
 * PURPOSE
 * /poc/firebase: the isolated Firebase AI Logic proof of concept. It is not part of the product
 * workflow. It proves, in this browser, that local (Gemini Nano) and cloud (Gemini) inference both
 * work through Firebase AI Logic, which source actually answered, how long it took, and that
 * structured output can be validated before anything depends on it.
 *
 * Hidden in production unless ENABLE_POC_PAGE=true, so a public deploy does not expose a page
 * that spends the project's quota on demand.
 */
import { notFound } from "next/navigation";
import { PocClient } from "./poc-client";

export const dynamic = "force-dynamic";

export default function FirebasePocPage() {
  if (process.env.NODE_ENV === "production" && process.env.ENABLE_POC_PAGE !== "true") notFound();
  return <PocClient />;
}
