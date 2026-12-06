import type { Sql } from "postgres";
import { getPushSender } from "./fcm.js";
import { emailHtml, sendEmail } from "./email.js";
import { emailsFor } from "../routes/contact-email.js";
import { sendNotificationSms } from "../sms/provider.js";
import { STAFF_EMAIL_DOMAIN, isTestAddress } from "../staff/identity.js";

/**
 * Notifications. The consumer calls handleNotifyEvent for the outbox topics below; this
 * decides who is told what, then delivers within the user's preferences (/me
 * notificationPrefs): push (FCM), email (Resend, confirmed address only, a chat at most
 * hourly) and SMS (Termii, only `urgent` notes — each text costs money).
 *
 *   deal.created     { dealId, seq: 1, … }               an offer or a quote
 *   deal.transition  { dealId, seq, from, to, actor, action }
 *   message.created  { messageId }                       a chat message (0033 trigger)
 *
 * The outbox is at-least-once, so each notification is first claimed by a dedupe key
 * (deal:<id>:<seq>:<user> / msg:<id>) — a redelivered poke finds it taken and stops.
 * A failed send is logged on the row, never thrown: a push is best-effort, and
 * retrying the whole message would re-run the claim and skip anyway.
 */
export const NOTIFY_TOPICS = new Set(["deal.created", "deal.transition", "message.created"]);

type Topic = "orders" | "messages" | "watch";
/** `urgent`: also worth an SMS (each costs money) — someone has to act, or money moved. */
export type Note = { userId: string; topic: Topic; title: string; body: string; key: string; data: Record<string, string>; tag?: string; urgent?: boolean };

type NotifyMsg = { topic: string; dealId?: string; seq?: number; action?: string; actor?: string; to?: string; messageId?: number };

export async function handleNotifyEvent(db: Sql, msg: NotifyMsg): Promise<void> {
  const notes =
    msg.topic === "message.created" ? await forMessage(db, Number(msg.messageId)) : await forDeal(db, msg);
  for (const n of notes) await deliver(db, n);
}

/** ₦8,000 — exact, since these are prices people agreed to. */
export function money(kobo: number | string): string {
  return `₦${(Number(kobo) / 100).toLocaleString("en-NG", { maximumFractionDigits: 2 })}`;
}
export function clip(s: string, n: number): string {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
}

/** 20h-decline reasons as the buyer reads them (same phrasings as the app). */
const DECLINE_WHY: Record<string, string> = {
  price_too_low: " — the price is too low",
  item_sold: " — it's already sold",
  delivery_terms: " — they can't meet the delivery terms",
};

type DealCtx = {
  id: string;
  buyer_id: string;
  seller_id: string;
  price_kobo: string;
  title: string;
  buyer_name: string | null;
  seller_name: string | null;
  conversation_id: string | null;
  booking: boolean;
};

async function forDeal(db: Sql, msg: NotifyMsg): Promise<Note[]> {
  if (!msg.dealId) return [];
  const [d] = await db<DealCtx[]>`
    select d.id, d.buyer_id, d.seller_id, d.price_kobo::text as price_kobo, l.title,
           pb.display_name as buyer_name, ps.display_name as seller_name,
           (select c.id from public.conversations c where c.listing_id = d.listing_id and c.buyer_id = d.buyer_id) as conversation_id,
           (d.terms ? 'booking') as booking
    from public.deals d
    join public.listings l on l.id = d.listing_id
    left join public.profiles pb on pb.id = d.buyer_id
    left join public.profiles ps on ps.id = d.seller_id
    where d.id = ${msg.dealId}`;
  if (!d) return [];
  const seq = Number(msg.seq ?? 1);
  // The event, not the deal row: by the time the poke arrives the deal may have moved on.
  const [ev] = await db<{ action: string; actor: string; price_kobo: string | null; to_state: string; reason: string | null }[]>`
    select action, actor, price_kobo::text as price_kobo, to_state, reason from public.deal_events
    where deal_id = ${d.id} and seq = ${seq}`;
  if (!ev) return [];

  const title = clip(d.title, 60);
  const price = money(ev.price_kobo ?? d.price_kobo);
  const buyer = d.buyer_name || "The buyer";
  const seller = d.seller_name || "The seller";
  const data: Record<string, string> = { type: "deal", dealId: d.id, ...(d.conversation_id ? { conversationId: d.conversation_id } : {}) };
  const out: Note[] = [];
  const to = (who: "buyer" | "seller", t: string, b: string, urgent = false) =>
    out.push({
      urgent,
      userId: who === "buyer" ? d.buyer_id : d.seller_id,
      topic: "orders",
      title: t,
      body: b,
      key: `deal:${d.id}:${seq}:${who}`,
      data,
      tag: `deal:${d.id}`,
    });
  const byBuyer = ev.actor === "BUYER";
  // A case that now waits on a person: tell every staff member (not one who is a party
  // to it). Before, staff only saw it when reconcile flagged it after 48h.
  // Staff work goes to staff by email, never into the app (0046): staff accounts are
  // separate, browser-only, and have no devices or in-app list.
  const toStaff = (t: string, b: string) => alertStaff(db, { key: `deal:${d.id}:${seq}`, dealId: d.id, subject: t, body: b });

  switch (ev.action) {
    // ── Negotiation ──
    case "offer":
      to("seller", `New offer: ${price}`, `${buyer} offered ${price} for ${title}.`);
      break;
    case "quote":
      to("buyer", `New quote: ${price}`, `${seller} quoted ${price} for ${title}.`);
      break;
    case "counter":
      if (byBuyer) to("seller", `Counter-offer: ${price}`, `${buyer} countered with ${price} for ${title}.`);
      else to("buyer", `Counter-offer: ${price}`, `${seller} countered with ${price} for ${title}.`);
      break;
    case "accept":
      if (byBuyer) to("seller", "Price accepted", `${buyer} accepted ${price} for ${title}. They'll pay into escrow next.`);
      else to("buyer", "Offer accepted — pay to secure it", `${seller} accepted ${price} for ${title}. Pay into escrow to lock it in.`, true);
      break;
    case "decline":
      to("buyer", "Offer declined", `${seller} declined your offer for ${title}${DECLINE_WHY[ev.reason ?? ""] ?? ""}.${ev.reason === "item_sold" ? "" : " You can send a new one."}`);
      break;
    case "cancel":
      to("buyer", "Deal cancelled", `${seller} cancelled the deal for ${title} before payment.`);
      break;
    case "withdraw":
      to("seller", "Buyer withdrew", `${buyer} withdrew from the deal for ${title}.`);
      break;
    case "expire":
      to("buyer", "Deal expired", `The deal for ${title} expired before it was completed.`);
      to("seller", "Deal expired", `The deal for ${title} expired before it was completed.`);
      break;

    // ── Payment ──
    case "payment_confirmed":
      to("buyer", "Payment secured in escrow", `${price} for ${title} is held safely until you confirm.`);
      if (d.booking) to("seller", "New booking paid", `${buyer} booked ${title}. The payment is in escrow.`, true);
      else to("seller", "Paid — hand it over", `${buyer} paid ${price} into escrow for ${title}. Hand it off, then mark it handed off.`, true);
      break;
    case "payment_failed":
      // Usually a checkout closed or left unfinished, not a declined card.
      to("buyer", "Payment not finished", `Your payment for ${title} wasn't completed. You can pay from the deal before it lapses.`);
      break;
    case "oversold":
      to("buyer", "Sold out — refund on its way", `${title} sold out before your payment landed. You're being refunded.`, true);
      to("seller", "Sold out — buyer refunded", `${buyer}'s payment for ${title} arrived after it sold out, so they're being refunded. Check the listing's stock.`);
      break;

    // ── Fulfilment ──
    case "hand_off":
      to("buyer", "Marked as handed off", `${seller} marked ${title} handed off. Confirm you've got it to release payment.`, true);
      break;
    case "confirm_receipt":
      to("seller", "Payment released", `${buyer} confirmed receipt of ${title}. Your payment has been released.`);
      break;
    case "auto_release":
      to("seller", "Payment released", `The confirmation window for ${title} ended, so your payment has been released.`);
      break;
    case "release_stage":
      to("seller", "Stage payment released", `A stage payment for ${title} has been released.`);
      break;
    case "check_out":
      to("seller", "Stay complete", `The stay at ${title} has ended and your payment has been released.`);
      to("buyer", "Thanks for staying", `Your stay at ${title} has ended. Any caution deposit comes back within 48 hours unless the host reports damage.`);
      break;
    case "cancel_refund":
      to("buyer", "Deal cancelled — refund on its way", `${seller} couldn't complete ${title}. You're being refunded from escrow.`, true);
      break;
    case "cancel_booking":
      to("seller", "Booking cancelled", `${buyer} cancelled their booking of ${title}.`);
      break;
    case "auto_refund":
      to("buyer", "Refund on its way", `The deal for ${title} wasn't completed in time, so you're being refunded.`, true);
      to("seller", "Deal refunded", `The deal for ${title} wasn't completed in time, so the buyer was refunded.`);
      break;

    // ── Disputes ──
    case "dispute":
      to("seller", "Dispute opened — respond within 24h", `${buyer} opened a dispute on ${title}. Respond within 24 hours or the buyer is refunded.`, true);
      break;
    case "respond":
      to("buyer", "Seller responded", `${seller} responded to your dispute on ${title}. Our team will review it.`);
      await toStaff("Dispute ready for review", `Both sides have answered on “${title}”. It needs a decision.`);
      break;
    case "claim_deposit":
      to("buyer", "Deposit claim", `${seller} has claimed the caution deposit for ${title}. Our team will review it.`);
      await toStaff("Deposit claim to review", `The host of “${title}” claimed the caution deposit. It needs a decision.`);
      break;
    case "resolve_release":
    case "resolve_refund":
    case "return_deposit": {
      const forBuyer = ev.action === "resolve_release" ? "The payment went to the seller." : ev.action === "resolve_refund" ? "You're being refunded." : "Your deposit is being returned.";
      const forSeller = ev.action === "resolve_release" ? "The payment has been released to you." : ev.action === "resolve_refund" ? "The buyer is being refunded." : "The deposit goes back to the guest.";
      to("buyer", "Dispute resolved", `Our team resolved the dispute on ${title}. ${forBuyer}`);
      to("seller", "Dispute resolved", `Our team resolved the dispute on ${title}. ${forSeller}`);
      break;
    }
    // pay (awaiting the webhook), book (told once paid): nothing to say yet.
  }
  return out;
}

/**
 * Email every staff admin about a case that needs a decision, once per event: the
 * staff_alerts row claims (key, staff member) first, so a redelivered outbox poke
 * sends nothing twice. Only staff-shaped accounts (company email, no phone) qualify.
 */
async function alertStaff(db: Sql, a: { key: string; dealId: string; subject: string; body: string }): Promise<void> {
  const staff = await db<{ user_id: string; email: string }[]>`
    select s.user_id, lower(u.email) as email from public.staff_roles s join auth.users u on u.id = s.user_id
    where s.role = 'admin' and lower(u.email) like ${"%@" + STAFF_EMAIL_DOMAIN} and coalesce(u.phone, '') = ''
      and u.deleted_at is null`;
  const base = (process.env.ADMIN_CONSOLE_URL ?? "https://wcpmarkets.com/admin").replace(/\/$/, "");
  const link = `${base}/disputes/${a.dealId}`;
  for (const st of staff) {
    const [claimed] = await db<{ id: number }[]>`
      insert into public.staff_alerts (staff_id, dedupe_key, deal_id, subject, body)
      values (${st.user_id}, ${a.key}, ${a.dealId}, ${a.subject}, ${a.body})
      on conflict (staff_id, dedupe_key) do nothing returning id`;
    if (!claimed) continue;
    if (isTestAddress(st.email)) {
      await db`update public.staff_alerts set status = 'skipped', detail = 'test_address' where id = ${claimed.id}`;
      continue;
    }
    const r = await sendEmail({
      to: st.email,
      subject: a.subject,
      text: `${a.body}\n\nOpen it in the staff console: ${link}`,
      html: emailHtml({ heading: a.subject, paragraphs: [a.body], button: { label: "Open in the console", href: link }, footer: "Sent to WCP Markets staff." }),
    });
    await db`update public.staff_alerts set status = ${r.status}, detail = ${r.error ?? r.ref ?? null} where id = ${claimed.id}`;
  }
}

async function forMessage(db: Sql, messageId: number): Promise<Note[]> {
  if (!Number.isFinite(messageId)) return [];
  const [m] = await db<{ sender_id: string; body: string; conversation_id: string; buyer_id: string; seller_id: string; deal_id: string | null; sender_name: string | null; title: string }[]>`
    select m.sender_id, m.body, m.conversation_id, c.buyer_id, c.seller_id, m.deal_id,
           p.display_name as sender_name, l.title
    from public.messages m
    join public.conversations c on c.id = m.conversation_id
    join public.listings l on l.id = c.listing_id
    left join public.profiles p on p.id = m.sender_id
    where m.id = ${messageId}`;
  if (!m) return [];
  const recipient = m.sender_id === m.buyer_id ? m.seller_id : m.buyer_id;
  return [
    {
      userId: recipient,
      topic: "messages",
      title: m.sender_name || "New message",
      body: clip(m.body, 140),
      key: `msg:${messageId}`,
      data: { type: "conversation", conversationId: m.conversation_id, ...(m.deal_id ? { dealId: m.deal_id } : {}) },
      tag: `conv:${m.conversation_id}`,
    },
  ];
}

const CHANNEL: Record<Topic, string> = { orders: "orders", messages: "messages", watch: "watch" };

type Prefs = { channels?: { push?: boolean; email?: boolean; sms?: boolean }; topics?: Record<string, boolean> };

export async function deliver(db: Sql, n: Note): Promise<void> {
  const [claimed] = await db<{ id: number }[]>`
    insert into public.notifications (user_id, dedupe_key, topic, title, body, data)
    values (${n.userId}, ${n.key}, ${n.topic}, ${n.title}, ${n.body}, ${db.json(n.data)})
    on conflict (dedupe_key) do nothing
    returning id`;
  if (!claimed) return; // a redelivered poke: already handled
  const id = claimed.id;

  const [p] = await db<{ prefs: Prefs | null }[]>`
    select notification_prefs as prefs from public.profiles where id = ${n.userId}`;
  const skip = (detail: string) => db`update public.notifications set status = 'skipped', detail = ${detail} where id = ${id}`;
  // A topic switched off: not wanted at all, on any channel (also hidden from 20l).
  if (p?.prefs?.topics?.[n.topic] === false) return void (await skip("topic_off"));

  // Blocked senders don't get through, even if the message was sent before the block.
  if (n.topic === "messages") {
    const [blocked] = await db`
      select 1 from public.blocks b join public.messages m on m.id = ${Number(n.key.slice(4))}
      where (b.blocker_id = ${n.userId} and b.blocked_id = m.sender_id) limit 1`;
    if (blocked) return void (await skip("blocked"));
  }
  // Defaults mirror 0022: push + SMS on, email off.
  const ch = { push: true, email: false, sms: true, ...(p?.prefs?.channels ?? {}) };

  // Each channel stands alone: one failing, or switched off, never stops the others.
  // Push switched off: no buzz, but it still shows in the in-app list.
  const push = ch.push ? await sendPush(db, n, id) : { status: "skipped", detail: "push_off" };
  await db`update public.notifications set status = ${push.status}, detail = ${push.detail} where id = ${id}`;
  if (ch.email) await emailNote(db, n, id);
  if (ch.sms && n.urgent) await smsNote(db, n, id);
}

async function sendPush(db: Sql, n: Note, id: number): Promise<{ status: string; detail: string | null }> {
  const devices = await db<{ token: string }[]>`select token from public.push_devices where user_id = ${n.userId}`;
  if (!devices.length) return { status: "no_device", detail: null };

  const sender = await getPushSender();
  if (sender.name === "mock") return { status: "mocked", detail: `${devices.length} device(s)` };

  let sent = 0;
  const errors: string[] = [];
  for (const d of devices) {
    // notificationId: a tap marks this row read in the app's list.
    const data = { ...n.data, notificationId: String(id) };
    const r = await sender.send({ token: d.token, title: n.title, body: n.body, data, tag: n.tag, channel: CHANNEL[n.topic] });
    if (r.ok) sent++;
    else {
      errors.push(r.error);
      if (r.gone) await db`delete from public.push_devices where token = ${d.token}`;
    }
  }
  return { status: sent ? "sent" : "failed", detail: errors.length ? errors.join(" | ").slice(0, 500) : `${sent} device(s)` };
}

/** Record a channel's outcome; a provider's error is appended to the row's detail. */
async function setChannel(db: Sql, id: number, channel: "email" | "sms", status: string, error?: string) {
  const note = error ? `${channel}: ${error}`.slice(0, 300) : null;
  if (channel === "email")
    await db`update public.notifications set email_status = ${status},
               detail = case when ${note}::text is null then detail else concat_ws(' | ', detail, ${note}::text) end
             where id = ${id}`;
  else
    await db`update public.notifications set sms_status = ${status},
               detail = case when ${note}::text is null then detail else concat_ws(' | ', detail, ${note}::text) end
             where id = ${id}`;
}

/** A chat is emailed at most once an hour: the first message says there's a conversation. */
const CHAT_EMAIL_GAP = "1 hour";

async function emailNote(db: Sql, n: Note, id: number): Promise<void> {
  try {
    const { email } = await emailsFor(db, n.userId); // confirmed addresses only
    if (!email) return void (await setChannel(db, id, "email", "no_address"));
    const chat = n.topic === "messages";
    if (chat && n.data.conversationId) {
      const [recent] = await db`
        select 1 from public.notifications
        where user_id = ${n.userId} and id <> ${id} and topic = 'messages'
          and email_status in ('sent', 'mocked') and data->>'conversationId' = ${n.data.conversationId}
          and created_at > now() - ${CHAT_EMAIL_GAP}::interval
        limit 1`;
      if (recent) return void (await setChannel(db, id, "email", "throttled"));
    }
    const lead = chat ? `${n.title} sent you a message on WCP Markets:` : null;
    const body = chat ? `“${n.body}”` : n.body;
    const footer =
      "Open the WCP Markets app to reply or take action. You're getting this because email updates are on; turn them off in Account → Notifications.";
    const r = await sendEmail({
      to: email,
      subject: chat ? `New message from ${n.title}` : n.title,
      text: [lead, body, "", footer].filter((x) => x !== null).join("\n"),
      html: emailHtml({ heading: chat ? "New message" : n.title, paragraphs: [lead, body].filter((x): x is string => !!x), footer }),
    });
    await setChannel(db, id, "email", r.status, r.error);
  } catch (e) {
    console.error("[notify] email:", (e as Error).message);
  }
}

/** One SMS segment where possible (160 characters). */
export function smsText(n: Pick<Note, "body">): string {
  return clip(`WCP Markets: ${n.body}`, 160);
}

async function smsNote(db: Sql, n: Note, id: number): Promise<void> {
  try {
    const [u] = await db<{ phone: string | null }[]>`select nullif(phone, '') as phone from auth.users where id = ${n.userId}`;
    if (!u?.phone) return void (await setChannel(db, id, "sms", "no_address"));
    const r = await sendNotificationSms(db, { to: u.phone, body: smsText(n), notificationId: id });
    await setChannel(db, id, "sms", r.status, r.error);
  } catch (e) {
    console.error("[notify] sms:", (e as Error).message);
  }
}
