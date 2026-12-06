import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { fetchSsm } from "../src/secrets.js";
import { createOffer, transition } from "../src/deals/commands.js";
import { buyerFeeKobo } from "../src/money/fees.js";

/**
 * Staff console practice cases: something in every tab (disputes, reports, held
 * listings, recoveries) to click through, on throwaway accounts only.
 *
 *   cd services/api && npx tsx scripts/seed-console-cases.ts
 *   cd services/api && npx tsx scripts/cleanup-console-cases.ts [--apply]
 *
 * Kept quiet on purpose:
 * - Every account is `clitest+consoleseed-…@wcp-test.local` with no phone and no push
 *   device, so the parties' notifications reach nothing outside the database.
 * - Deals run on the mock escrow rail (no payment_provider), so a refund or release
 *   from the console settles through the mock webhook. No Paystack call.
 * - The outbox rows these setup steps raise are dropped before the 60 s relay: no staff
 *   alert email for the seeded answers, no price-watch alert for the listings.
 * - Recovery numbers are +2340… (no Nigerian number starts with 0 after +234), so an
 *   approve/reject text from the console fails at Termii instead of reaching a person.
 *
 * Accounts carry app_metadata.seed = "console-cases"; the cleanup finds them by that.
 */
export const SEED_TAG = "console-cases";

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
const admin = { apikey: SERVICE, Authorization: `Bearer ${SERVICE}`, "Content-Type": "application/json" };
const naira = (n: number) => n * 100;

async function main() {
  const sql = postgres((await fetchSsm("/wcp/api/database-url"))!, { prepare: false, max: 2 });
  try {
    const [already] = await sql`select count(*)::int n from auth.users where raw_app_meta_data->>'seed' = ${SEED_TAG}`;
    if (already!.n) throw new Error(`${already!.n} console-seed accounts already exist — run cleanup-console-cases.ts --apply first`);

    // ── People ────────────────────────────────────────────────────────────────
    async function person(role: string, name: string, p: { store?: string; state: string; city: string; level?: 1 | 2 }) {
      const email = `clitest+consoleseed-${role}-${Date.now()}@wcp-test.local`;
      const r = await fetch(`${BASE}/auth/v1/admin/users`, {
        method: "POST", headers: admin,
        body: JSON.stringify({ email, email_confirm: true, password: `Seed-${randomUUID()}`, app_metadata: { seed: SEED_TAG } }),
      });
      const body = (await r.json()) as { id?: string; msg?: string };
      if (!body.id) throw new Error(`create ${role}: ${r.status} ${body.msg ?? ""}`);
      await sql`
        insert into public.profiles (id, display_name, store_name, state, city, verification_level)
        values (${body.id}, ${name}, ${p.store ?? null}, ${p.state}, ${p.city}, ${p.level ?? 1})
        on conflict (id) do update set display_name = excluded.display_name, store_name = excluded.store_name,
          state = excluded.state, city = excluded.city, verification_level = excluded.verification_level`;
      return body.id;
    }
    const gadgetHub = await person("seller-gadgets", "Emeka Obi", { store: "Ikeja Gadget Hub", state: "Lagos", city: "Ikeja", level: 2 });
    const soundCity = await person("seller-audio", "Halima Bello", { store: "Sound City Abuja", state: "FCT", city: "Wuse", level: 2 });
    const quickDeals = await person("seller-quick", "Tunde Bakare", { store: "QuickDeals NG", state: "Lagos", city: "Yaba" });
    const chidi = await person("buyer-chidi", "Chidi Okafor", { state: "Lagos", city: "Surulere" });
    const aisha = await person("buyer-aisha", "Aisha Musa", { state: "FCT", city: "Garki" });
    const femi = await person("buyer-femi", "Femi Adeyemi", { state: "Oyo", city: "Ibadan" });
    const ngozi = await person("buyer-ngozi", "Ngozi Eze", { state: "Enugu", city: "Enugu" });
    const recA = await person("recover-a", "Bola Ahmed", { state: "Lagos", city: "Lekki", level: 2 });
    const recANew = await person("recover-a-new", "Bola Ahmed", { state: "Lagos", city: "Lekki" });
    const recB = await person("recover-b", "Kemi Lawal", { state: "Kano", city: "Kano" });
    const recBNew = await person("recover-b-new", "Kemi Lawal", { state: "Kano", city: "Kano" });

    // ── Listings ──────────────────────────────────────────────────────────────
    const photo = async (title: string) =>
      (await sql<{ image_paths: string[] }[]>`
        select image_paths from public.listings where title like ${title + "%"} and array_length(image_paths, 1) > 0
        order by array_length(image_paths, 1) desc limit 1`)[0]?.image_paths ?? null;
    type L = { seller: string; category: string; title: string; description: string; price: number; state: string; city: string;
      status: "active" | "held" | "under_review"; images: string[] | null; screening?: { code: string; detail: string }[] };
    async function listing(l: L): Promise<string> {
      return sql.begin(async (tx) => {
        const [row] = await tx<{ id: string }[]>`
          insert into public.listings (seller_id, lane, category, title, description, price_kobo, stock, condition,
                                       state, city, image_paths, status, screening, screened_at)
          values (${l.seller}, 'goods', ${l.category}, ${l.title}, ${l.description}, ${l.price}, 1, 'used',
                  ${l.state}, ${l.city}, ${l.images}, ${l.status},
                  ${l.screening ? sql.json(l.screening) : null}, ${l.screening ? sql`now() - interval '3 hours'` : null})
          returning id`;
        // Going live raises a price-watch event; drop it before the relay sees it.
        await tx`delete from public.outbox where relayed_at is null and topic = 'listing.priced' and payload->>'listingId' = ${row!.id}`;
        return row!.id;
      });
    }
    const iphone = await photo("iPhone 13 Pro");
    const ps5 = await photo("Sony PlayStation 5");
    const switchOled = await photo("Nintendo Switch OLED");
    const tv = await photo("Samsung 55");
    const laptop = await photo("HP EliteBook 840");
    const monitor = await photo("Dell UltraSharp");

    // ── Disputes ──────────────────────────────────────────────────────────────
    const quietDeal = (dealId: string) => sql`delete from public.outbox where relayed_at is null and deal_id = ${dealId}`;
    async function dispute(d: {
      seller: string; buyer: string; listing: Omit<L, "seller" | "status">; handOff?: boolean; reason: string; evidence: string;
      chat: [who: "buyer" | "seller", text: string][]; answer?: { response: string; evidence: string };
    }) {
      const listingId = await listing({ ...d.listing, seller: d.seller, status: "active" });
      const g = await createOffer(sql, { listingId, buyerId: d.buyer, priceKobo: d.listing.price, qty: 1 });
      if (!g.ok) throw new Error(`offer: ${g.code}`);
      const dealId = g.deal.id;
      const step = async (a: Parameters<typeof transition>[1]) => {
        const r = await transition(sql, a);
        if (!r.ok) throw new Error(`${a.action}: ${r.code}`);
        await quietDeal(dealId);
      };
      await quietDeal(dealId);
      await step({ dealId, actor: "SELLER", actorId: d.seller, action: "accept" });
      await step({ dealId, actor: "BUYER", actorId: d.buyer, action: "pay" });
      await step({ dealId, actor: "SYSTEM", action: "payment_confirmed", idempotencyKey: `seed:${dealId}:hold`, providerRef: `mock_hold_${dealId}`, confirmedAmountKobo: d.listing.price + buyerFeeKobo(d.listing.price) });
      if (d.handOff) await step({ dealId, actor: "SELLER", actorId: d.seller, action: "hand_off" });

      const [conv] = await sql<{ id: string }[]>`select id from public.conversations where listing_id = ${listingId} and buyer_id = ${d.buyer}`;
      let minutesAgo = 60 * 30;
      for (const [who, text] of d.chat) {
        minutesAgo -= 90;
        await sql`insert into public.messages (conversation_id, sender_id, body, deal_id, created_at)
                  values (${conv!.id}, ${who === "buyer" ? d.buyer : d.seller}, ${text}, ${dealId}, now() - ${minutesAgo + " minutes"}::interval)`;
      }

      await step({ dealId, actor: "BUYER", actorId: d.buyer, action: "dispute", reason: d.reason });
      await sql`insert into public.dispute_cases (deal_id, opened_by, reason, buyer_evidence, created_at)
                values (${dealId}, ${d.buyer}, ${d.reason}, ${d.evidence}, now() - interval '5 hours')`;
      if (d.answer) {
        await step({ dealId, actor: "SELLER", actorId: d.seller, action: "respond", reason: d.answer.response });
        await sql`update public.dispute_cases set status = 'responded', seller_response = ${d.answer.response},
                    seller_evidence = ${d.answer.evidence}, responded_at = now() - interval '2 hours' where deal_id = ${dealId}`;
      }
      // Sold, so it leaves search (no price-watch event: the trigger only fires on active).
      await sql`update public.listings set status = 'sold', stock = 0 where id = ${listingId}`;
      return dealId;
    }

    const d1 = await dispute({
      seller: gadgetHub, buyer: chidi, handOff: true,
      listing: { category: "phones", title: "iPhone 13 Pro — 256GB, Sierra Blue", description: "UK used, battery health 89%, Face ID working. Comes with box and cable.", price: naira(585_000), state: "Lagos", city: "Ikeja", images: iphone },
      reason: "Not as described: Face ID doesn't work and the battery is at 74%, not 89%.",
      evidence: "Face ID fails to set up (error: 'Face ID is not available'). Settings shows battery maximum capacity 74%. Listing said 89% and Face ID working.",
      chat: [["buyer", "Hi, is the Face ID working?"], ["seller", "Yes, everything works perfectly. Battery 89%."], ["buyer", "Ok, paying now."], ["seller", "Handed to the dispatch rider. You'll have it within the hour."], ["buyer", "Face ID isn't working and battery shows 74%. This is not what you described."]],
      answer: { response: "The phone was tested before dispatch. Face ID worked and battery was 89%.", evidence: "I have a video from the morning of dispatch showing Face ID unlocking and the battery screen. Buyer may have dropped it." },
    });
    const d2 = await dispute({
      seller: soundCity, buyer: chidi, handOff: true,
      listing: { category: "tv-audio", title: "Sony WH-1000XM5 headphones — Black", description: "Barely used, all accessories, original receipt.", price: naira(320_000), state: "FCT", city: "Wuse", images: tv },
      reason: "Never arrived: marked as handed off but I never received it.",
      evidence: "Seller says it was sent with GIG Logistics but the waybill number they gave doesn't track. Nothing delivered to my address.",
      chat: [["buyer", "Can you deliver to Surulere?"], ["seller", "Yes, I'll send it with GIG. 2–3 days."], ["seller", "Sent. Waybill 7739-1182."], ["buyer", "It's been 6 days. The waybill doesn't track."]],
      answer: { response: "Sent through GIG Logistics on the day of payment.", evidence: "Waybill 7739-1182, drop-off receipt from GIG Wuse branch. The delay is with the courier, not me." },
    });
    const d3 = await dispute({
      seller: quickDeals, buyer: aisha,
      listing: { category: "gaming", title: "PlayStation 5 Slim — with 2 controllers", description: "Disc edition, 1TB, two DualSense controllers, FIFA 24.", price: naira(610_000), state: "Lagos", city: "Yaba", images: ps5 },
      reason: "Seller stopped replying after I paid and hasn't handed it over.",
      evidence: "Paid 4 days ago. Seller hasn't responded to messages or arranged delivery.",
      chat: [["buyer", "Is it still available? Can I pick up in Yaba?"], ["seller", "Available. Pay and I'll send my address."], ["buyer", "Paid. Please send the address."], ["buyer", "Hello? It's been 3 days."]],
    });

    // ── Reports ───────────────────────────────────────────────────────────────
    const fakeSwitch = await listing({ seller: quickDeals, category: "gaming", title: "Nintendo Switch OLED — brand new, sealed", description: "Brand new sealed. Very cheap because I have many. Serious buyers only.", price: naira(95_000), state: "Lagos", city: "Yaba", status: "under_review", images: switchOled });
    const copyLaptop = await listing({ seller: quickDeals, category: "laptops", title: "HP EliteBook 840 G9 — i7, 32GB, 1TB", description: "Original HP, sealed in box. 1 year warranty.", price: naira(420_000), state: "Lagos", city: "Yaba", status: "active", images: laptop });
    const report = (r: { reporter: string; target: "listing" | "user" | "message"; listing?: string; message?: number; reported: string; reason: string; details: string; paused?: boolean; hoursAgo: number }) =>
      sql`insert into public.reports (reporter_id, target_type, listing_id, message_id, reported_user_id, reason, details, paused_listing, created_at)
          values (${r.reporter}, ${r.target}, ${r.listing ?? null}, ${r.message ?? null}, ${r.reported}, ${r.reason}, ${r.details}, ${r.paused ?? false}, now() - ${r.hoursAgo + " hours"}::interval)`;
    await report({ reporter: femi, target: "listing", listing: fakeSwitch, reported: quickDeals, reason: "scam", details: "New sealed Switch OLED for ₦95k is impossible. Seller asked me to pay to his bank account first.", paused: true, hoursAgo: 20 });
    await report({ reporter: ngozi, target: "listing", listing: fakeSwitch, reported: quickDeals, reason: "scam", details: "Same price trick as a seller I saw on Instagram. Asked for a deposit outside the app.", hoursAgo: 9 });
    await report({ reporter: femi, target: "listing", listing: copyLaptop, reported: quickDeals, reason: "counterfeit", details: "The photos are from HP's website and the serial number he sent me is for an 840 G8.", hoursAgo: 6 });

    // A message report: a rude reply in a chat.
    const askMonitor = await listing({ seller: gadgetHub, category: "computers", title: "Dell UltraSharp 27\" 4K — U2723QE", description: "Excellent condition, USB-C hub monitor.", price: naira(380_000), state: "Lagos", city: "Ikeja", status: "active", images: monitor });
    const [conv] = await sql<{ id: string }[]>`insert into public.conversations (listing_id, buyer_id, seller_id, last_message_at) values (${askMonitor}, ${ngozi}, ${gadgetHub}, now() - interval '4 hours') returning id`;
    await sql`insert into public.messages (conversation_id, sender_id, body, created_at) values (${conv!.id}, ${ngozi}, 'Would you take ₦330k?', now() - interval '5 hours')`;
    const [rude] = await sql<{ id: string }[]>`insert into public.messages (conversation_id, sender_id, body, created_at) values (${conv!.id}, ${gadgetHub}, 'Are you mad? Don''t waste my time with that rubbish offer. Go and buy from the market.', now() - interval '4 hours') returning id`;
    await report({ reporter: ngozi, target: "message", message: Number(rude!.id), reported: gadgetHub, reason: "harassment", details: "I made a normal offer and got insulted.", hoursAgo: 3 });
    await report({ reporter: aisha, target: "user", reported: quickDeals, reason: "scam", details: "Took my payment for a PS5 and stopped replying. Has other fake listings.", hoursAgo: 2 });
    await sql`delete from public.outbox where relayed_at is null and topic = 'message.created' and payload::text like ${"%" + conv!.id + "%"}`;

    // ── Held listings ─────────────────────────────────────────────────────────
    await listing({ seller: soundCity, category: "phones", title: "iPhone 15 Pro Max 512GB — Natural Titanium", description: "Clean, no scratches. Call or WhatsApp 0803 000 0000 for faster response. Price slightly negotiable.", price: naira(1_350_000), state: "FCT", city: "Wuse", status: "held", images: iphone,
      screening: [{ code: "contact_details", detail: "A phone number in the description (0803 000 0000)." }] });
    await listing({ seller: quickDeals, category: "laptops", title: "MacBook Pro M3 14\" — 18GB, 512GB", description: "Brand new. Pay to my account directly and I'll waive the fee, then I deliver same day.", price: naira(1_100_000), state: "Lagos", city: "Yaba", status: "held", images: laptop,
      screening: [{ code: "off_platform_payment", detail: "Asks buyers to pay outside escrow (\"pay to my account directly\")." }] });
    await listing({ seller: quickDeals, category: "tv-audio", title: "Samsung 65\" Neo QLED 8K", description: "Brand new in box, last one.", price: naira(150_000), state: "Lagos", city: "Yaba", status: "held", images: tv,
      screening: [{ code: "price_far_below", detail: "₦150,000 is far below similar listings (usually ₦2,000,000 or more)." }] });

    // ── Recoveries ────────────────────────────────────────────────────────────
    await sql`insert into public.account_recoveries (account_id, requester_id, lost_phone, new_phone, branch, status, attempts, created_at)
              values (${recA}, ${recANew}, '+2340000000101', '+2340000000102', 'seller', 'review', 2, now() - interval '7 hours')`;
    await sql`insert into public.account_recoveries (account_id, requester_id, lost_phone, new_phone, branch, status, attempts, hold_until, created_at)
              values (${recB}, ${recBNew}, '+2340000000201', '+2340000000202', 'basic', 'holding', 0, now() + interval '20 hours', now() - interval '4 hours')`;

    const counts = await sql`
      select (select count(*) from public.deals where state in ('DISPUTED','DISPUTED_RESPONDED') and id = any(${[d1, d2, d3]}::uuid[]))::int disputes,
             (select count(*) from public.reports r join auth.users u on u.id = r.reporter_id where r.status = 'open' and u.raw_app_meta_data->>'seed' = ${SEED_TAG})::int reports,
             (select count(*) from public.listings l join auth.users u on u.id = l.seller_id where l.status = 'held' and u.raw_app_meta_data->>'seed' = ${SEED_TAG})::int held,
             (select count(*) from public.account_recoveries a join auth.users u on u.id = a.account_id where a.status in ('review','holding') and u.raw_app_meta_data->>'seed' = ${SEED_TAG})::int recoveries`;
    console.log("seeded:", counts[0]);
  } finally {
    await sql.end({ timeout: 5 });
  }
}
main().catch((e) => { console.error("FAIL", e instanceof Error ? e.message : e); process.exit(1); });
