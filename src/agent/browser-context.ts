/**
 * PURPOSE
 * Builds the agent's AgentContext in the browser. Each read-only tool is backed by a server
 * route under /api/cases/{id}, so PayPal credentials and the database never reach the browser.
 * Evidence bytes are fetched only when the model opens a file.
 */
import type { CaseBrief } from "@/ai/hybrid/brief";
import type { AgentContext, EvidenceMeta } from "./core";

const base = (id: string) => `/api/cases/${encodeURIComponent(id)}`;

async function getJson(url: string): Promise<unknown> {
  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) throw new Error(`${url} returned HTTP ${res.status}`);
  return res.json();
}

/** ArrayBuffer → base64 without blowing the call stack on multi-MB files. */
export function toBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

export function remoteAgentContext(c: { id: string; dispute: Record<string, unknown>; evidence: EvidenceMeta[] }, brief: CaseBrief | null): AgentContext {
  return {
    disputeId: c.id,
    dispute: c.dispute,
    evidence: c.evidence,
    brief,
    getTransaction: () => getJson(`${base(c.id)}/transaction`),
    readEvidence: async (evidenceId) => {
      const res = await fetch(`${base(c.id)}/evidence/${encodeURIComponent(evidenceId)}`, { cache: "no-store" });
      if (!res.ok) throw new Error(`evidence ${evidenceId} returned HTTP ${res.status}`);
      return { mimeType: res.headers.get("content-type") ?? "application/octet-stream", base64: toBase64(await res.arrayBuffer()) };
    },
  };
}
