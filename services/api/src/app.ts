import { OpenAPIHono, createRoute, z } from "@hono/zod-openapi";
import { auth, type AuthEnv } from "./middleware/auth.js";
import { clientIp } from "./middleware/rate-limit.js";
import { getDb } from "./db.js";
import { registerListings } from "./routes/listings.js";
import { registerDeals } from "./routes/deals.js";
import { registerDisputes } from "./routes/disputes.js";
import { registerReviews } from "./routes/reviews.js";
import { registerKyc } from "./routes/kyc.js";
import { registerWebhooks } from "./routes/webhooks.js";
import { registerResendWebhook } from "./routes/resend-webhook.js";
import { registerProfiles } from "./routes/profiles.js";
import { registerConversations } from "./routes/conversations.js";
import { registerReports } from "./routes/reports.js";
import { registerListingReview } from "./routes/listing-review.js";
import { registerActivity } from "./routes/activity.js";
import { registerVehicles } from "./routes/vehicles.js";
import { registerViewings } from "./routes/viewings.js";
import { registerServices } from "./routes/services.js";
import { registerBookings } from "./routes/bookings.js";
import { registerAttachments } from "./routes/attachments.js";
import { registerRecovery } from "./routes/recovery.js";
import { registerSessions } from "./routes/sessions.js";
import { registerStaffAuth } from "./routes/staff-auth.js";
import { registerPayoutAccounts } from "./routes/payout-accounts.js";
import { registerContactEmail } from "./routes/contact-email.js";
import { registerSearch } from "./routes/search.js";
import { registerPushDevices } from "./routes/push-devices.js";
import { registerNotifications } from "./routes/notifications.js";
import { registerWatch } from "./routes/watch.js";
import { registerAccount } from "./routes/account.js";
import { registerListingStats } from "./routes/listing-stats.js";
import { registerDelivery } from "./routes/delivery.js";
import { kickOutbox } from "./deals/sqs-relay.js";

/**
 * The WCP API — one Hono app serving the whole contract'd REST surface, defined
 * with `@hono/zod-openapi` so the same Zod schemas validate requests AND emit the
 * OpenAPI document (see scripts/emit-openapi.ts). Runs locally via server.ts and
 * (later) as an AWS Lambda.
 *
 * Phase-2 M0 scaffold: `/health`, `/me`, `/auth/otp/request`. Grows one milestone
 * at a time.
 */
export function createApp() {
  const app = new OpenAPIHono<AuthEnv>();

  const ErrorSchema = z.object({ error: z.string() }).openapi("Error");

  // After a successful write, relay what it put in the outbox now (a push, an escrow
  // command) rather than on the sweeper's next minute. Best-effort; never fails the request.
  app.use("*", async (c, next) => {
    await next();
    if (c.req.method === "GET" || c.req.method === "HEAD" || c.req.method === "OPTIONS" || c.res.status >= 400) return;
    const db = await getDb();
    if (db) await kickOutbox(db);
  });

  // POST /deals/{id}/pay takes an optional body (expectedTotalKobo, 0040). Clients that
  // predate it send no body — sometimes still labelled application/json, which the
  // route's validator would reject as malformed JSON. An empty body means "{}".
  app.use("/deals/:id/pay", async (c, next) => {
    if (c.req.method === "POST") {
      const text = await c.req.raw.clone().text();
      if (!text.trim()) {
        const headers = new Headers(c.req.raw.headers);
        headers.set("content-type", "application/json");
        headers.delete("content-length");
        c.req.raw = new Request(c.req.raw.url, { method: "POST", headers, body: "{}" });
      }
    }
    await next();
  });

  // ── GET /health ───────────────────────────────────────────────────────────
  const HealthSchema = z
    .object({ status: z.literal("ok"), ts: z.string() })
    .openapi("Health");

  app.openapi(
    createRoute({
      method: "get",
      path: "/health",
      summary: "Liveness check",
      tags: ["system"],
      responses: {
        200: {
          description: "Service is up",
          content: { "application/json": { schema: HealthSchema } },
        },
      },
    }),
    (c) => c.json({ status: "ok" as const, ts: new Date().toISOString() }),
  );

  // ── Profiles, addresses, blocking, public seller profile (Phase 3 A) ──────
  registerProfiles(app);

  // ── Conversations + inbox (Phase 3 A) ─────────────────────────────────────
  registerConversations(app);
  registerReports(app);
  registerListingReview(app);
  registerActivity(app);
  // ── Vehicles lane + logged viewings (Phase 3 C) ───────────────────────────
  registerVehicles(app);
  registerViewings(app);
  registerServices(app);
  // ── Property shortlets: dated bookings into escrow (Phase 3 E) ─────────────
  registerBookings(app);
  registerAttachments(app);
  // ── AI search: interpret, photo, zero-results suggestions (Phase 3 I) ──────
  registerSearch(app);

  // ── POST /auth/otp/request ──────────────────────────────────────────────────
  // Throttled OTP request. Rate-limiting lives HERE (per-phone + per-IP) so a bare
  // SMS-sending endpoint can't be pumped. Forwards to Supabase Auth when
  // configured; 501 until SUPABASE_URL/ANON_KEY are set.
  const OtpOk = z.object({ status: z.literal("sent") }).openapi("OtpRequested");

  app.openapi(
    createRoute({
      method: "post",
      path: "/auth/otp/request",
      summary: "Request a phone OTP (rate-limited)",
      tags: ["auth"],
      request: {
        body: {
          content: {
            "application/json": {
              schema: z.object({ phone: z.string().min(8) }).openapi("OtpRequest"),
            },
          },
        },
      },
      responses: {
        202: {
          description: "OTP dispatched",
          content: { "application/json": { schema: OtpOk } },
        },
        429: {
          description: "Rate limited",
          content: { "application/json": { schema: ErrorSchema } },
        },
        501: {
          description: "Auth not configured",
          content: { "application/json": { schema: ErrorSchema } },
        },
        502: {
          description: "Upstream OTP send failed",
          content: { "application/json": { schema: ErrorSchema } },
        },
      },
    }),
    async (c) => {
      const { phone } = c.req.valid("json");
      const db = await getDb();
      if (db) {
        const checks: { bucket: string; limit: number }[] = [
          { bucket: `otp:phone:${phone}`, limit: 3 },
          { bucket: `otp:ip:${clientIp(c)}`, limit: 10 },
        ];
        for (const ch of checks) {
          const rows = await db<{ allowed: boolean }[]>`
            select public.consume_rate_limit(${ch.bucket}, ${ch.limit}, ${900}) as allowed
          `;
          if (!rows[0]?.allowed) return c.json({ error: "rate_limited" }, 429);
        }
      }

      const url = process.env.SUPABASE_URL;
      const anon = process.env.SUPABASE_ANON_KEY;
      if (!url || !anon) return c.json({ error: "auth_not_configured" }, 501);

      const res = await fetch(`${url}/auth/v1/otp`, {
        method: "POST",
        headers: { "Content-Type": "application/json", apikey: anon },
        body: JSON.stringify({ phone, create_user: true }),
      });
      if (!res.ok) return c.json({ error: "otp_send_failed" }, 502);
      return c.json({ status: "sent" as const }, 202);
    },
  );

  // ── Listings (M1 — Goods) ────────────────────────────────────────────────
  registerListings(app);
  registerListingStats(app);

  // ── Deals + chat (M3) ─────────────────────────────────────────────────────
  registerDeals(app);
  registerDelivery(app);

  // ── Disputes (M6) ─────────────────────────────────────────────────────────
  registerDisputes(app);

  // ── Reviews (M7 — escrow-gated) ───────────────────────────────────────────
  registerReviews(app);

  // ── KYC + payouts (M8 — payout-gated on L2) ───────────────────────────────
  registerKyc(app);
  registerPayoutAccounts(app);
  registerContactEmail(app);
  registerAccount(app);
  registerPushDevices(app);
  registerNotifications(app);
  registerWatch(app);

  // ── Account recovery + signed-in devices (Phase 3 G) ──────────────────────
  registerRecovery(app);
  registerSessions(app);
  registerStaffAuth(app);

  // ── Escrow webhooks (M4) — raw signed endpoint, not in the client contract ──
  registerWebhooks(app);
  registerResendWebhook(app);

  // Security scheme for the emitted spec.
  app.openAPIRegistry.registerComponent("securitySchemes", "bearerAuth", {
    type: "http",
    scheme: "bearer",
    bearerFormat: "JWT",
  });

  return app;
}

export type App = ReturnType<typeof createApp>;

/** OpenAPI 3.1 document — the committed contract artifact + runtime `/openapi.json`. */
export function openApiDocument(app: App): Record<string, unknown> {
  const doc = app.getOpenAPI31Document({
    openapi: "3.1.0",
    info: {
      title: "WCP Markets API",
      version: "0.0.1",
      description: "Contract-first API for the WCP Markets platform.",
    },
  }) as unknown as Record<string, unknown>;
  markMoneyInt64(doc);
  return doc;
}

/**
 * Money is integer kobo, and real amounts outgrow 32 bits fast: a ₦50M flat is
 * 5,000,000,000 kobo, past Int32's ~₦21.5M. JSON numbers are fine to 2^53, but typed
 * clients map a bare `integer` to Int32 (Kotlin `Int`), so every money field is
 * stamped `format: int64` here, in one place, rather than on each schema by hand:
 * any property or query parameter named `*Kobo`, plus the `minPrice`/`maxPrice` filters
 * (as query params, and as the AI-search `SearchFilters` properties).
 */
const MONEY_PARAM = /Kobo$|^(min|max)Price$/;
function markMoneyInt64(node: unknown, key?: string): void {
  if (Array.isArray(node)) {
    for (const n of node) markMoneyInt64(n);
    return;
  }
  if (!node || typeof node !== "object") return;
  const o = node as Record<string, unknown>;
  // A query parameter: { name: "minPrice", in: "query", schema: {...} }
  if (typeof o.name === "string" && o.in && MONEY_PARAM.test(o.name)) stampInt64(o.schema);
  for (const [k, v] of Object.entries(o)) {
    if (key === "properties" && MONEY_PARAM.test(k)) stampInt64(v);
    markMoneyInt64(v, k);
  }
}
function stampInt64(schema: unknown): void {
  if (!schema || typeof schema !== "object") return;
  const s = schema as Record<string, unknown>;
  const t = s.type;
  if (t === "integer" || (Array.isArray(t) && t.includes("integer"))) s.format = "int64";
}
