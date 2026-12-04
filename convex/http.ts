import { httpRouter } from "convex/server";
import { httpAction } from "./_generated/server";
import { internal } from "./_generated/api";
import { emailConfigured, sendEmail } from "./lib/email";
import { parsePartRequest, partRequestEmail } from "./lib/partRequest";
import { contactEmail, parseContactMessage } from "./lib/contactMessage";
import { safeEqual, webhookReferences } from "./lib/tcg";

const http = httpRouter();

// The website calls these from the browser, on a different domain.
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

const HOUR = 60 * 60 * 1000;
const TOO_MANY = "We've had a lot of messages just now. Please try again later, email info@levispares.co.za or call 012 770 3389.";

const FALLBACK = "We couldn't send your message. Please email info@levispares.co.za or call 012 770 3389 instead.";

/**
 * A form endpoint that emails the shop (ORDER_NOTIFY_EMAIL) with the visitor
 * as the reply-to address, so staff can answer by replying.
 */
function formToShop<T extends { email: string }>(
  kind: string,
  /** Most messages per hour: from one visitor, and from everyone together. */
  limits: { perVisitor: number; overall: number },
  parse: (body: unknown) => { error: string } | T,
  build: (form: T) => { subject: string; html: string; text: string; attachments?: Array<{ filename: string; content: string }> },
) {
  return httpAction(async (ctx, request) => {
    // Each message becomes an email to the shop, so cap how many can be sent.
    const visitor = request.headers.get("x-forwarded-for")?.split(",")[0].trim().slice(0, 64);
    const allowed = await ctx.runMutation(internal.rateLimits.hit, {
      limits: [
        ...(visitor ? [{ key: `${kind}:${visitor}`, limit: limits.perVisitor, windowMs: HOUR }] : []),
        { key: `${kind}:all`, limit: limits.overall, windowMs: HOUR },
      ],
    });
    if (!allowed) return json({ error: TOO_MANY }, 429);

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return json({ error: "Invalid request" }, 400);
    }
    const parsed = parse(body);
    if ("error" in parsed) return json({ error: parsed.error }, 400);

    const to = process.env.ORDER_NOTIFY_EMAIL;
    if (!emailConfigured() || !to) {
      console.error(`${kind} not sent: email is not set up (RESEND_API_KEY, EMAIL_FROM, ORDER_NOTIFY_EMAIL)`);
      return json({ error: FALLBACK }, 503);
    }

    const email = build(parsed);
    const result = await sendEmail({
      to,
      subject: email.subject,
      html: email.html,
      text: email.text,
      replyTo: parsed.email,
      attachments: email.attachments,
      idempotencyKey: `${kind}-${crypto.randomUUID()}`,
      category: kind.replace(/-/g, "_"),
    });
    if (!result.ok) {
      console.error(`${kind} email failed: ${result.error}`);
      return json({ error: FALLBACK }, 502);
    }
    return json({ ok: true });
  });
}

const preflight = httpAction(async () => new Response(null, { status: 204, headers: CORS }));

/** "Can't find your part?" requests, with any photos attached. */
http.route({
  path: "/part-request",
  method: "POST",
  handler: formToShop(
    "part-request",
    { perVisitor: 5, overall: 40 },
    (body) => { const r = parsePartRequest(body); return "error" in r ? r : r.request; },
    partRequestEmail,
  ),
});
http.route({ path: "/part-request", method: "OPTIONS", handler: preflight });

/** The contact page's message form. */
http.route({
  path: "/contact",
  method: "POST",
  handler: formToShop(
    "contact",
    { perVisitor: 5, overall: 60 },
    (body) => { const r = parseContactMessage(body); return "error" in r ? r : r.message; },
    contactEmail,
  ),
});
http.route({ path: "/contact", method: "OPTIONS", handler: preflight });

/**
 * The Courier Guy (Ship Logic) webhook for tracking events. Its payloads are
 * not signed, so the URL carries a secret token, and an event is only a hint:
 * the shipment is fetched from the API again before anything changes.
 */
http.route({
  path: "/courier/webhook",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const secret = process.env.TCG_WEBHOOK_SECRET;
    const token = new URL(request.url).searchParams.get("token") ?? "";
    if (!secret || !safeEqual(token, secret)) return new Response("Unauthorized", { status: 401 });

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return new Response("Invalid JSON", { status: 400 });
    }
    // Dimension changes arrive as an array; each entry names its shipment.
    const references = (Array.isArray(body) ? body : [body]).flatMap(webhookReferences);
    if (references.length > 0) await ctx.runMutation(internal.courier.webhookHint, { references: [...new Set(references)] });
    return new Response("OK", { status: 200 });
  }),
});

export default http;
