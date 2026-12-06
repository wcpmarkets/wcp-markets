import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import postgres from "postgres";
import { fetchSsm } from "../src/secrets.js";

/**
 * Removes everything seed-console-cases.ts made: its accounts (app_metadata.seed =
 * "console-cases") and their deals, listings, chats, reports, recoveries and
 * notifications. Listing photos are borrowed from other listings, so storage is left alone.
 *
 *   cd services/api && npx tsx scripts/cleanup-console-cases.ts           # dry run
 *   cd services/api && npx tsx scripts/cleanup-console-cases.ts --apply
 */
const SEED_TAG = "console-cases";
const APPLY = process.argv.includes("--apply");

function loadEnv(file: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
    const m = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line);
    if (m) out[m[1]!] = m[2]!.replace(/^["']|["']$/g, "");
  }
  return out;
}
const env = loadEnv(resolve(process.cwd(), "../../apps/marketing/.env.local"));
const BASE = env.SUPABASE_URL!;
const SERVICE = env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_SECRET_KEY!;
const admin = { apikey: SERVICE, Authorization: `Bearer ${SERVICE}` };

async function main() {
  const sql = postgres((await fetchSsm("/wcp/api/database-url"))!, { prepare: false, max: 1 });
  try {
    const users = (await sql<{ id: string }[]>`select id from auth.users where raw_app_meta_data->>'seed' = ${SEED_TAG}`).map((u) => u.id);
    const deals = (await sql<{ id: string }[]>`select id from public.deals where seller_id = any(${users}::uuid[]) or buyer_id = any(${users}::uuid[])`).map((d) => d.id);
    const listings = (await sql<{ id: string }[]>`select id from public.listings where seller_id = any(${users}::uuid[])`).map((l) => l.id);
    const recoveries = (await sql<{ id: string }[]>`select id from public.account_recoveries where account_id = any(${users}::uuid[]) or requester_id = any(${users}::uuid[])`).map((r) => r.id);
    console.log(`${APPLY ? "deleting" : "would delete"}: ${users.length} accounts, ${deals.length} deals, ${listings.length} listings, ${recoveries.length} recoveries`);
    if (!APPLY || !users.length) return;

    const has = async (t: string, col: string) =>
      (await sql`select 1 from information_schema.columns where table_schema = 'public' and table_name = ${t} and column_name = ${col}`).length > 0;

    await sql.begin(async (tx) => {
      await tx`select set_config('wcp.allow_review_erasure', 'on', true)`;
      for (const t of ["reviews", "ledger_entries", "payments", "payment_refunds", "payouts", "deal_milestones", "dispute_cases",
                       "bookings", "staff_alerts", "reconciliation_exceptions", "deal_deadlines", "outbox"]) {
        if (!(await has(t, "deal_id"))) continue;
        const r = await tx`delete from ${tx("public." + t)} where deal_id = any(${deals}::uuid[]) returning 1`;
        if (r.length) console.log(`   ${t}: ${r.length}`);
      }
      await tx`delete from public.outbox where relayed_at is null and payload->>'listingId' = any(${listings}::text[])`;
      if (await has("sms_log", "recovery_id")) await tx`delete from public.sms_log where recovery_id = any(${recoveries}::uuid[])`;
      await tx`delete from public.account_recoveries where id = any(${recoveries}::uuid[])`;
      await tx`delete from public.reports where reporter_id = any(${users}::uuid[]) or reported_user_id = any(${users}::uuid[])`;
      await tx`delete from public.notifications where user_id = any(${users}::uuid[])`;
      await tx`delete from public.deals where id = any(${deals}::uuid[])`;
      await tx`delete from public.listings where id = any(${listings}::uuid[])`; // conversations, messages, saves cascade
    });
    let gone = 0;
    for (const u of users) if ((await fetch(`${BASE}/auth/v1/admin/users/${u}`, { method: "DELETE", headers: admin })).ok) gone++;
    console.log(`removed ${gone}/${users.length} accounts`);
  } finally {
    await sql.end({ timeout: 5 });
  }
}
main().catch((e) => { console.error("FAIL", e instanceof Error ? e.message : e); process.exit(1); });
