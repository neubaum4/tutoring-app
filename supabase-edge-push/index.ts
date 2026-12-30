// Supabase Edge Function: send-homework-reminders
// Deploy with: supabase functions deploy send-homework-reminders --no-verify-jwt
// Required Secrets (never commit to Git!):
//   VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT (e.g. mailto:you@example.com)
//   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY (auto-provided in Supabase Edge Runtime)

import webpush from "npm:web-push@3.6.7";
import { createClient } from "npm:@supabase/supabase-js@2";

function todayKST(): string {
  const now = new Date();
  const kst = new Date(now.getTime() + 9 * 60 * 60 * 1000);
  return kst.toISOString().slice(0, 10);
}

Deno.serve(async (_req) => {
  try {
    const publicKey = Deno.env.get("VAPID_PUBLIC_KEY") || "";
    const privateKey = Deno.env.get("VAPID_PRIVATE_KEY") || "";
    const subject = Deno.env.get("VAPID_SUBJECT") || "mailto:admin@example.com";
    const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";

    if (!publicKey || !privateKey) {
      return new Response(JSON.stringify({ error: "Missing VAPID keys" }), { status: 500 });
    }

    webpush.setVapidDetails(subject, publicKey, privateKey);
    const sb = createClient(supabaseUrl, serviceKey);
    const today = todayKST();

    const { data: subs, error: subErr } = await sb
      .from("push_subscriptions")
      .select("id, user_id, student_id, endpoint, p256dh, auth")
      .eq("enabled", true);

    if (subErr) throw subErr;
    if (!subs || subs.length === 0) {
      return new Response(JSON.stringify({ ok: true, sent: 0, today }));
    }

    let sent = 0;
    let removed = 0;

    for (const sub of subs) {
      if (!sub.student_id) continue;

      // Active daily items applicable today (recurring OR only_date = today)
      const { data: items } = await sb
        .from("daily_items")
        .select("id, title, only_date")
        .eq("student_id", sub.student_id)
        .eq("active", true);

      const dueItems = (items || []).filter((i) => !i.only_date || i.only_date === today);
      if (dueItems.length === 0) continue;

      const { data: logs } = await sb
        .from("daily_logs")
        .select("item_id, stamped")
        .eq("student_id", sub.student_id)
        .eq("log_date", today)
        .eq("stamped", true);

      const doneIds = new Set((logs || []).map((l) => l.item_id));
      const remaining = dueItems.filter((i) => !doneIds.has(i.id));
      if (remaining.length === 0) continue;

      const payload = JSON.stringify({
        title: "과외숙제했나요?",
        body:
          remaining.length === 1
            ? `오늘 '${remaining[0].title}' 숙제가 아직 안 올라왔어요!`
            : `오늘 숙제 ${remaining.length}개(${remaining[0].title} 등)가 아직 안 올라왔어요!`,
        url: "./?tab=daily",
      });

      try {
        await webpush.sendNotification(
          {
            endpoint: sub.endpoint,
            keys: { p256dh: sub.p256dh, auth: sub.auth },
          },
          payload
        );
        sent++;
      } catch (err: any) {
        if (err && (err.statusCode === 404 || err.statusCode === 410)) {
          await sb.from("push_subscriptions").delete().eq("id", sub.id);
          removed++;
        }
      }
    }

    return new Response(
      JSON.stringify({ ok: true, today, sent, removed }),
      { headers: { "Content-Type": "application/json" } }
    );
  } catch (err: any) {
    return new Response(
      JSON.stringify({ error: err?.message || String(err) }),
      { status: 500, headers: { "Content-Type": "application/json" } }
    );
  }
});
