/**
 * PURPOSE
 * The one place the browser initialises Firebase, App Check and Firebase AI Logic.
 * Everything else asks for `getFirebaseAI()` and never touches `initializeApp` itself.
 *
 * CONFIG
 * The Firebase web config is read from NEXT_PUBLIC_FIREBASE_* variables. These identify the
 * Firebase project and are public by design (they ship in every Firebase web app); access is
 * protected by App Check, not by hiding them. They still live in .env.local, not in code.
 *
 * APP CHECK
 * Firebase AI Logic rejects requests without a valid App Check token (enforced for all projects
 * since Nov 2, 2026). Two modes:
 * - Local development: set NEXT_PUBLIC_APPCHECK_DEBUG=true. On localhost only, the SDK then prints
 *   a debug token in the browser console; register it once in the Firebase console
 *   (App Check > Apps > Manage debug tokens). The token itself is never stored in this repo.
 * - Deployed: reCAPTCHA Enterprise with NEXT_PUBLIC_RECAPTCHA_ENTERPRISE_SITE_KEY (a public key).
 *
 * Browser-only: calling these functions during server rendering throws.
 */
import { getApp, getApps, initializeApp, type FirebaseApp } from "firebase/app";
import { initializeAppCheck, ReCaptchaEnterpriseProvider } from "firebase/app-check";
import { getAI, GoogleAIBackend, type AI } from "firebase/ai";
import { z } from "zod";

const FirebaseConfig = z.object({
  apiKey: z.string().min(1, "fill in NEXT_PUBLIC_FIREBASE_API_KEY= in .env.local"),
  authDomain: z.string().min(1, "fill in NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN= in .env.local"),
  projectId: z.string().min(1, "fill in NEXT_PUBLIC_FIREBASE_PROJECT_ID= in .env.local"),
  appId: z.string().min(1, "fill in NEXT_PUBLIC_FIREBASE_APP_ID= in .env.local"),
});

/** Cloud model used for every in-cloud call. Recorded with each result. */
export const CLOUD_MODEL = process.env.NEXT_PUBLIC_GEMINI_CLOUD_MODEL?.trim() || "gemini-3.5-flash-lite";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

let ai: AI | null = null;

/** Throws a readable "fill in X=" error when the Firebase config is incomplete. */
function readConfig() {
  // Next.js only inlines NEXT_PUBLIC_* values referenced literally, so list each one.
  const parsed = FirebaseConfig.safeParse({
    apiKey: process.env.NEXT_PUBLIC_FIREBASE_API_KEY?.trim(),
    authDomain: process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN?.trim(),
    projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID?.trim(),
    appId: process.env.NEXT_PUBLIC_FIREBASE_APP_ID?.trim(),
  });
  if (!parsed.success) {
    throw new Error(`Firebase is not configured: ${parsed.error.issues.map((i) => i.message).join("; ")}`);
  }
  return parsed.data;
}

function startAppCheck(app: FirebaseApp) {
  const debug = process.env.NEXT_PUBLIC_APPCHECK_DEBUG === "true";
  const isLocal = LOCAL_HOSTS.has(window.location.hostname);
  const siteKey = process.env.NEXT_PUBLIC_RECAPTCHA_ENTERPRISE_SITE_KEY?.trim();

  if (debug && isLocal) {
    // `true` asks the SDK to generate a debug token and print it to the console.
    (self as unknown as { FIREBASE_APPCHECK_DEBUG_TOKEN?: boolean }).FIREBASE_APPCHECK_DEBUG_TOKEN = true;
  } else if (!siteKey) {
    throw new Error(
      "App Check is not configured: fill in NEXT_PUBLIC_RECAPTCHA_ENTERPRISE_SITE_KEY= (deployed) " +
        "or set NEXT_PUBLIC_APPCHECK_DEBUG=true and use localhost (development).",
    );
  }
  // In debug mode the debug token replaces the provider's attestation, but the API still needs a
  // provider object; the placeholder key is never used for a real reCAPTCHA call.
  initializeAppCheck(app, {
    provider: new ReCaptchaEnterpriseProvider(siteKey || "debug-mode-placeholder"),
    isTokenAutoRefreshEnabled: true,
  });
}

/** The shared Firebase AI Logic instance (Gemini Developer API backend). */
export function getFirebaseAI(): AI {
  if (typeof window === "undefined") throw new Error("Firebase AI Logic runs in the browser only.");
  if (ai) return ai;
  const app = getApps().length ? getApp() : initializeApp(readConfig());
  startAppCheck(app);
  ai = getAI(app, { backend: new GoogleAIBackend() });
  return ai;
}
