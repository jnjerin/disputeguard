/**
 * PURPOSE
 * /demo: the no-login demo inbox. Lists the synthetic disputes from src/demo/fixtures.ts in the
 * same AG Grid inbox the real console uses. No database, no PayPal account, no sign-in. The
 * dispute DATA is seeded; every AI step on a case page runs live in the visitor's browser.
 */
import { Cpu, Cloud, FlaskConical } from "lucide-react";
import { DEMO_CASES } from "@/demo/fixtures";
import { InboxGrid, type InboxRow } from "../inbox-grid";

export const dynamic = "force-dynamic";

export default function DemoInbox() {
  const now = Date.now();
  const rows: InboxRow[] = DEMO_CASES.map((c) => ({
    id: c.id,
    buyer: `${c.buyer} · ${c.title}`,
    reason: c.reason,
    status: "WAITING_FOR_SELLER_RESPONSE",
    stage: "INQUIRY",
    amountValue: c.amount,
    amountCurrency: "USD",
    due: new Date(now + c.dueInDays * 86_400_000).toISOString(),
    decision: null,
    confidence: null,
    injection: false,
    evidenceCount: c.evidence.length,
    createdAt: c.createTime,
  }));

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Demo disputes</h1>
        <p className="mt-1 max-w-3xl text-sm text-slate-600">
          Open any case to analyze it. Triage runs on <strong>Gemini Nano on your device</strong> when your browser supports it, and
          escalates to <strong>cloud Gemini</strong> only when needed. The evidence investigation runs in the cloud. Everything goes through Firebase AI Logic.
        </p>
      </div>
      <div className="flex flex-wrap gap-3 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
        <FlaskConical className="h-5 w-5 shrink-0" aria-hidden />
        <div className="space-y-1">
          <p><strong>Synthetic data, live AI.</strong> These disputes, buyers and messages are invented. The model calls are real and happen when you click.</p>
          <p className="flex flex-wrap items-center gap-1 text-xs">
            <Cpu className="h-3.5 w-3.5" aria-hidden /> On-device inference needs Chrome desktop 139+ with the built-in model. Other browsers use
            <Cloud className="h-3.5 w-3.5" aria-hidden /> cloud inference. Approvals are simulated: nothing is ever sent to PayPal from the demo.
          </p>
        </div>
      </div>
      <InboxGrid rows={rows} hrefBase="/demo" />
    </div>
  );
}
