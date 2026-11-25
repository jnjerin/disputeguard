/**
 * PURPOSE
 * /demo/{id}: one synthetic dispute, with the same layout as the real case page: header with the
 * deadline countdown, the hybrid analyzer, the buyer conversation, the sample evidence, and the
 * approval panel. Approvals are simulated (demo-workspace.tsx); nothing reaches PayPal.
 */
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, FileText, ImageIcon } from "lucide-react";
import { loadCase } from "@/cases/repository";
import { Countdown } from "@/components/ui";
import { findDemoCase } from "@/demo/fixtures";
import { allowedActions } from "@/lib/disputes-shared";
import { money, reasonLabel, statusLabel } from "@/lib/format";
import { DemoWorkspace } from "./demo-workspace";

export const dynamic = "force-dynamic";

export default async function DemoCasePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const c = findDemoCase(decodeURIComponent(id));
  if (!c) notFound();
  const bundle = await loadCase(c.id);
  const d = bundle.dispute as { seller_response_due_date?: string; status: string; messages?: { posted_by: string; time_posted: string; content: string }[] };

  return (
    <div className="space-y-5">
      <Link href="/demo" className="inline-flex items-center gap-1 text-sm text-slate-500 hover:text-slate-800"><ArrowLeft className="h-4 w-4" aria-hidden /> Demo disputes</Link>

      <div className="flex flex-wrap items-start justify-between gap-4 rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
        <div>
          <div className="font-mono text-xs text-slate-500">{c.id} · synthetic</div>
          <h1 className="mt-1 text-2xl font-semibold tracking-tight">{money(c.amount, "USD")} · {reasonLabel(c.reason)}</h1>
          <div className="mt-2 flex flex-wrap items-center gap-2 text-sm text-slate-600">
            <span className="rounded-full bg-slate-100 px-2 py-0.5">{statusLabel(d.status)}</span>
            <span>Buyer: {c.buyer}</span>
            <span>Item: {c.item}</span>
          </div>
          <p className="mt-2 text-sm text-slate-500">{c.title}</p>
        </div>
        <div className="flex flex-col items-end gap-2">
          <div className="text-xs font-medium uppercase tracking-wide text-slate-500">Response due</div>
          <Countdown due={d.seller_response_due_date ?? null} className="text-sm" />
        </div>
      </div>

      <DemoWorkspace caseId={c.id} dispute={bundle.dispute} evidence={bundle.evidence} allowed={[...allowedActions(bundle.dispute)]}>
        <section className="rounded-xl border border-slate-200 bg-white shadow-sm">
          <h2 className="flex items-center gap-2 border-b border-slate-100 px-4 py-3 font-semibold"><FileText className="h-4 w-4 text-slate-500" aria-hidden />Conversation</h2>
          <ul className="space-y-3 p-4">
            {[...(d.messages ?? [])].sort((a, b) => a.time_posted.localeCompare(b.time_posted)).map((m, i) => (
              <li key={i} className={`rounded-lg p-3 text-sm ${m.posted_by === "SELLER" ? "ml-8 bg-indigo-50" : "mr-8 bg-slate-50"}`}>
                <div className="mb-1 text-xs text-slate-500">{m.posted_by} · {new Date(m.time_posted).toLocaleString("en-US", { timeZone: "UTC" })} UTC</div>
                <div className="whitespace-pre-wrap text-slate-800">{m.content}</div>
              </li>
            ))}
          </ul>
        </section>
        <section className="rounded-xl border border-slate-200 bg-white shadow-sm">
          <h2 className="flex items-center gap-2 border-b border-slate-100 px-4 py-3 font-semibold"><ImageIcon className="h-4 w-4 text-slate-500" aria-hidden />Evidence (sample files)</h2>
          <div className="p-4">
            {bundle.evidence.length === 0 && <p className="text-sm text-slate-500">The merchant has no evidence on this case.</p>}
            <ul className="space-y-1.5">
              {bundle.evidence.map((e) => (
                <li key={e.id} className="flex items-center justify-between rounded-lg border border-slate-100 px-3 py-2 text-sm">
                  <a className="text-brand-700 hover:underline" href={`/api/cases/${encodeURIComponent(c.id)}/evidence/${e.id}`} target="_blank" rel="noreferrer">{e.filename}</a>
                  <span className="text-xs text-slate-400">{Math.ceil(e.size / 1024)} KB</span>
                </li>
              ))}
            </ul>
          </div>
        </section>
      </DemoWorkspace>
    </div>
  );
}
