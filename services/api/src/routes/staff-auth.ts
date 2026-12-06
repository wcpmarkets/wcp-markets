import { createRoute, z, type OpenAPIHono } from "@hono/zod-openapi";
import { getDb } from "../db.js";
import type { AuthEnv } from "../middleware/auth.js";
import { clientIp } from "../middleware/rate-limit.js";
import { emailHtml, sendEmail } from "../notify/email.js";
import { getServiceKey } from "../supabase.js";
import { isCompanyEmail, isTestAddress } from "../staff/identity.js";

/**
 * Staff console sign-in, step 1: email a one-time code to a staff address.
 *
 * Staff sign in to the browser console only, with their company email (see
 * staff/identity.ts). The code is minted by Supabase Auth (admin generate_link, which
 * sends nothing itself) and emailed here through Resend, so no Supabase SMTP setup is
 * needed and only a staff admin's company address can ever receive one. Step 2 is the
 * console verifying that code with Supabase Auth (type "email") for a normal session.
 *
 * Every request gets the same 204, whatever the address: the endpoint can't be used to
 * find out who is staff.
 */
const CODE_TTL_MIN = 60; // Supabase's OTP lifetime (auth config), for the email's wording

export function registerStaffAuth(app: OpenAPIHono<AuthEnv>) {
  app.openapi(
    createRoute({
      method: "post",
      path: "/admin/auth/code",
      summary: "Email a staff sign-in code to a company address (same answer for any address)",
      tags: ["admin"],
      request: {
        body: {
          content: {
            "application/json": { schema: z.object({ email: z.string().email().max(254) }).openapi("StaffCodeRequest") },
          },
        },
      },
      responses: {
        204: { description: "If the address belongs to staff, a code is on its way" },
        429: { description: "Too many codes requested" },
      },
    }),
    async (c) => {
      const email = c.req.valid("json").email.trim().toLowerCase();
      const db = await getDb();
      if (!db || !isCompanyEmail(email) || isTestAddress(email)) return c.body(null, 204);

      for (const [bucket, limit] of [[`staff-code:${email}`, 5], [`staff-code:ip:${clientIp(c)}`, 20]] as const) {
        const [r] = await db<{ allowed: boolean }[]>`select public.consume_rate_limit(${bucket}, ${limit}, 3600) as allowed`;
        if (!r?.allowed) return c.json({ error: "rate_limited" }, 429);
      }

      // A staff admin: company email, no phone, the admin role (0046 keeps the role off
      // any other kind of account; this repeats the shape check for safety).
      const [staff] = await db`
        select u.id from auth.users u join public.staff_roles s on s.user_id = u.id
        where lower(u.email) = ${email} and coalesce(u.phone, '') = '' and u.deleted_at is null
          and s.role = 'admin'`;
      if (!staff) return c.body(null, 204);

      const code = await mintCode(email);
      if (!code) return c.body(null, 204);
      const r = await sendEmail({
        to: email,
        subject: `${code} is your WCP Markets staff sign-in code`,
        text: `Your WCP Markets staff console sign-in code is ${code}. It works for ${CODE_TTL_MIN} minutes. If you didn't ask for it, someone may be trying your address — tell the team.`,
        html: emailHtml({
          heading: "Staff console sign-in",
          paragraphs: [`Your sign-in code is ${code}.`, "Enter it on the WCP Markets staff console."],
          footer: `It works for ${CODE_TTL_MIN} minutes. If you didn't ask for it, someone may be trying your address — tell the team.`,
        }),
      });
      if (r.status === "mocked") console.warn("[staff-auth] no Resend key — sign-in code not sent");
      return c.body(null, 204);
    },
  );
}

/** A one-time email code from Supabase Auth, without Supabase sending anything. */
async function mintCode(email: string): Promise<string | null> {
  const key = await getServiceKey();
  const url = process.env.SUPABASE_URL?.replace(/\/$/, "");
  if (!key || !url) return null;
  try {
    const res = await fetch(`${url}/auth/v1/admin/generate_link`, {
      method: "POST",
      headers: { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ type: "magiclink", email }),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) {
      console.error("[staff-auth] generate_link", res.status, (await res.text()).slice(0, 200));
      return null;
    }
    const body = (await res.json()) as { email_otp?: string; properties?: { email_otp?: string } };
    return body.email_otp ?? body.properties?.email_otp ?? null;
  } catch (e) {
    console.error("[staff-auth] generate_link failed:", e instanceof Error ? e.message : e);
    return null;
  }
}
