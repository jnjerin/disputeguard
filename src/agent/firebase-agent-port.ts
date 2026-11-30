/**
 * PURPOSE
 * AgentModelPort implemented with Firebase AI Logic: the investigation agent's model calls go to
 * cloud Gemini (InferenceMode.ONLY_IN_CLOUD) from the browser. Browser-only.
 *
 * Why cloud only: on-device inference has no function calling, no multi-turn and no PDF input,
 * all of which the investigation needs. The on-device model does the triage step instead.
 *
 * HISTORY AND THOUGHT SIGNATURES
 * The session keeps the provider's own `Content[]` history and pushes each model reply back
 * exactly as received, so Gemini's thought signatures on function calls survive between turns.
 * (The SDK strips its client-side `type` tags from parts before sending.)
 */
import { getGenerativeModel, InferenceMode, type Content, type FunctionDeclaration, type GenerativeModel, type Part } from "firebase/ai";
import { CLOUD_MODEL, getFirebaseAI } from "@/ai/firebase/client";
import { toSource } from "@/ai/hybrid/firebase-port";
import type { AgentModelPort, InputPart, InvestigationSession, ModelTurn, ToolSpec } from "./core";

const CALL_TIMEOUT_MS = 90_000;

function toParts(parts: InputPart[]): Part[] {
  return parts.map((p) =>
    p.kind === "text" ? { type: "text", text: p.text } : { type: "inlineData", inlineData: { mimeType: p.mimeType, data: p.base64 } },
  );
}

function toDeclarations(tools: ToolSpec[]): FunctionDeclaration[] {
  return tools.map((t) => ({
    name: t.name,
    description: t.description,
    ...(t.parameters ? { parameters: t.parameters as FunctionDeclaration["parameters"] } : {}),
  }));
}

async function timed(model: GenerativeModel, contents: Content[]): Promise<{ turn: ModelTurn; content: Content | undefined }> {
  const started = performance.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`Cloud inference timed out after ${CALL_TIMEOUT_MS / 1000}s`)), CALL_TIMEOUT_MS);
  });
  const result = await Promise.race([model.generateContent({ contents }), timeout]).finally(() => clearTimeout(timer));
  const ms = Math.round(performance.now() - started);
  const r = result.response;
  const calls = r.functionCalls() ?? [];
  let text = "";
  try {
    text = r.text();
  } catch {
    text = ""; // a pure function-call reply has no text
  }
  const u = r.usageMetadata;
  return {
    turn: {
      text,
      toolCalls: calls.map((c) => ({ id: c.id, name: c.name, args: (c.args ?? {}) as Record<string, unknown> })),
      ms,
      usage: { input: u?.promptTokenCount ?? 0, output: (u?.candidatesTokenCount ?? 0) + (u?.thoughtsTokenCount ?? 0) },
      source: toSource(r.inferenceSource),
    },
    content: r.candidates?.[0]?.content,
  };
}

export const firebaseAgentPort: AgentModelPort = {
  model: CLOUD_MODEL,

  startInvestigation(system: string, tools: ToolSpec[]): InvestigationSession {
    const model = getGenerativeModel(getFirebaseAI(), {
      mode: InferenceMode.ONLY_IN_CLOUD,
      inCloudParams: { model: CLOUD_MODEL, systemInstruction: system, tools: [{ functionDeclarations: toDeclarations(tools) }] },
    });
    const history: Content[] = [];
    return {
      async send({ parts, toolResults }) {
        // Tool results go back in a "user" turn: the Gemini API rejects role "function"
        // ("Role 'function' is not supported. Please use a valid role: user, model").
        // Any extra input parts join the same turn so user turns never repeat back to back.
        const turnParts = [
          ...(toolResults ?? []).map((t) => ({ type: "functionResponse" as const, functionResponse: { id: t.id, name: t.name, response: { result: t.output } } })),
          ...(parts?.length ? toParts(parts) : []),
        ];
        if (turnParts.length) history.push({ role: "user", parts: turnParts });
        const { turn, content } = await timed(model, history);
        if (content) history.push(content);
        return turn;
      },
    };
  },

  async decide(system: string, parts: InputPart[], jsonSchema: object): Promise<ModelTurn> {
    const model = getGenerativeModel(getFirebaseAI(), {
      mode: InferenceMode.ONLY_IN_CLOUD,
      inCloudParams: {
        model: CLOUD_MODEL,
        systemInstruction: system,
        generationConfig: { responseMimeType: "application/json", responseJsonSchema: jsonSchema as Record<string, unknown> },
      },
    });
    return (await timed(model, [{ role: "user", parts: toParts(parts) }])).turn;
  },
};
