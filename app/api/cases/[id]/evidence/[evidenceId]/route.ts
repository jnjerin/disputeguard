/**
 * PURPOSE
 * GET /api/cases/{id}/evidence/{evidenceId}: one evidence file's bytes (read-only).
 * Backs the agent's read_evidence tool; the browser fetches a file only when the model opens it.
 * The evidence id must belong to the case, so one case cannot read another case's files.
 */
import { CaseNotFound, loadEvidenceFile } from "@/cases/repository";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string; evidenceId: string }> }) {
  const { id, evidenceId } = await params;
  try {
    const f = await loadEvidenceFile(decodeURIComponent(id), decodeURIComponent(evidenceId));
    return new Response(new Uint8Array(f.data), { headers: { "Content-Type": f.mimeType, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
  } catch (e) {
    if (e instanceof CaseNotFound) return Response.json({ error: "evidence not found" }, { status: 404 });
    console.error("[api/cases/evidence] failed:", (e as Error).message);
    return Response.json({ error: "could not load the evidence file" }, { status: 500 });
  }
}
