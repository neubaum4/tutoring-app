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

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });

  try {
    const publicKey = Deno.env.get("VAPID_PUBLIC_KEY") || "";
    const privateKey = Deno.env.get("VAPID_PRIVATE_KEY") || "";
    const subject = Deno.env.get("VAPID_SUBJECT") || "mailto:admin@example.com";
    const supabaseUrl = Deno.env.get("SUPABASE_URL") || "";
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";

    if (!publicKey || !privateKey) {
      return new Response(JSON.stringify({ error: "Missing VAPID keys" }), { status: 500, headers: CORS });
    }

    webpush.setVapidDetails(subject, publicKey, privateKey);
    const sb = createClient(supabaseUrl, serviceKey);
    const today = todayKST();
    const reqBody = req.method === "POST" ? await req.json().catch(() => ({})) : {};

    // Instant lock-screen push to teacher (owner) when a student finishes homework
    if (reqBody && reqBody.mode === "owner_notify") {
      const studentName = String(reqBody.student_name || "학생");
      const logDate = String(reqBody.log_date || today);
      const completed = Number(reqBody.completed_count || 0);
      const total = Number(reqBody.total_count || 0);
      const studentId = reqBody.student_id ? Number(reqBody.student_id) : null;
      const isTest = Boolean(reqBody.test);

      let ownerUserId: string | null = null;
      if (studentId) {
        const { data: st } = await sb.from("students").select("owner_id").eq("id", studentId).maybeSingle();
        if (st && st.owner_id) ownerUserId = st.owner_id;
      }

      let q = sb.from("push_subscriptions").select("id, user_id, student_id, endpoint, p256dh, auth").eq("enabled", true);
      if (ownerUserId) {
        q = q.eq("user_id", ownerUserId);
      } else {
        q = q.is("student_id", null);
      }
      const { data: ownerSubs, error: oErr } = await q;
      if (oErr) throw oErr;

      const payload = JSON.stringify({
        title: "과외숙제했나요?",
        body: isTest
          ? "🔔 잠금화면 알림 테스트예요! 잘 울리나요?"
          : total > 0
            ? `✅ ${studentName} 학생이 ${logDate} 숙제(${completed}/${total})를 모두 완료했어요!`
            : `✅ ${studentName} 학생이 ${logDate} 숙제를 업로드했어요!`,
        url: "./?tab=daily",
      });

      let sent = 0;
      let removed = 0;
      for (const sub of (ownerSubs || [])) {
        try {
          await webpush.sendNotification(
            { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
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
        JSON.stringify({ ok: true, mode: "owner_notify", sent, removed }),
        { headers: { ...CORS, "Content-Type": "application/json" } }
      );
    }

    // Manual push reminder sent by teacher to a specific student
    if (reqBody && reqBody.mode === "student_remind") {
      const studentId = reqBody.student_id ? Number(reqBody.student_id) : null;
      const customMsg = String(reqBody.message || "").trim();
      const logDate = String(reqBody.log_date || today);
      if (!studentId) {
        return new Response(JSON.stringify({ ok: false, error: "missing_student_id" }), {
          status: 400,
          headers: { ...CORS, "Content-Type": "application/json" },
        });
      }

      const { data: studentSubs, error: sErr } = await sb
        .from("push_subscriptions")
        .select("id, user_id, student_id, endpoint, p256dh, auth")
        .eq("enabled", true)
        .eq("student_id", studentId);
      if (sErr) throw sErr;

      const payload = JSON.stringify({
        title: "과외숙제했나요?",
        body: customMsg || `${logDate} 숙제가 아직 안 올라왔어요!`,
        url: "./?tab=daily",
      });

      let sent = 0;
      let removed = 0;
      for (const sub of (studentSubs || [])) {
        try {
          await webpush.sendNotification(
            { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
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
        JSON.stringify({ ok: true, mode: "student_remind", sent, removed }),
        { headers: { ...CORS, "Content-Type": "application/json" } }
      );
    }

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
