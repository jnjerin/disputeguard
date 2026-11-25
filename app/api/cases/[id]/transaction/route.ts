/**
 * PURPOSE
 * GET /api/cases/{id}/transaction: the disputed payment's capture record (read-only).
 * Backs the agent's get_transaction tool. PayPal credentials stay on the server.
 */
import { CaseNotFound, loadTransaction } from "@/cases/repository";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  try {
    return Response.json(await loadTransaction(decodeURIComponent(id)), { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    if (e instanceof CaseNotFound) return Response.json({ error: "case not found" }, { status: 404 });
    console.error("[api/cases/transaction] failed:", (e as Error).message);
    return Response.json({ error: "could not load the transaction" }, { status: 500 });
  }
}
