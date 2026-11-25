/**
 * PURPOSE
 * Server-side feature switches.
 *
 * ENABLE_PAYPAL_CONSOLE=true turns on the real PayPal sandbox console (inbox, dispute pages,
 * audit log, sync and every PayPal write). It is OFF by default because the app has no merchant
 * login yet: on a public deployment anyone could otherwise trigger sandbox writes. With it off,
 * the public site serves only the no-login demo (/demo), which never touches PayPal or the DB.
 */
export const paypalConsoleEnabled = () => process.env.ENABLE_PAYPAL_CONSOLE?.trim() === "true";

export const CONSOLE_DISABLED_MESSAGE = "The PayPal console is disabled on this deployment (ENABLE_PAYPAL_CONSOLE is not true).";
