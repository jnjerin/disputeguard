/**
 * PURPOSE
 * GET /api/cases/{id}: read-only case bundle (dispute record + evidence list, no file bytes)
 * for the browser-side triage and investigation. Demo ids always work; real sandbox disputes
 * only when ENABLE_PAYPAL_CONSOLE=true. Unknown or disallowed ids get a plain 404.
 */
import { CaseNotFound, loadCase } from "@/cases/repository";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  try {
    return Response.json(await loadCase(decodeURIComponent(id)), { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    if (e instanceof CaseNotFound) return Response.json({ error: "case not found" }, { status: 404 });
    console.error("[api/cases] load failed:", (e as Error).message);
    return Response.json({ error: "could not load the case" }, { status: 500 });
  }
}
