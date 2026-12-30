// Supabase Edge Function: notify-kakao-homework
// Secrets required:
//   KAKAO_REST_API_KEY
//   (optional) KAKAO_CLIENT_SECRET
//   SUPABASE_URL (auto-provided)
//   SUPABASE_SERVICE_ROLE_KEY (auto-provided)
//
// Deploy with "Verify JWT with legacy secret" = OFF.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const APP_URL = "https://gwaoe-check.vercel.app";
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, "Content-Type": "application/json; charset=utf-8" },
  });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
    const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
    const restKey = Deno.env.get("KAKAO_REST_API_KEY") || "";
    const clientSecret = Deno.env.get("KAKAO_CLIENT_SECRET") || "";

    if (!restKey) {
      return json({ ok: false, error: "KAKAO_REST_API_KEY secret missing" }, 500);
    }

    const sb = createClient(supabaseUrl, serviceKey);
    const url = new URL(req.url);

    // 1) Exchange Kakao OAuth authorization code -> save tokens
    if (url.searchParams.get("action") === "auth") {
      const { code, redirect_uri } = await req.json();
      if (!code || !redirect_uri) {
        return json({ ok: false, error: "code and redirect_uri required" }, 400);
      }
      const params = new URLSearchParams({
        grant_type: "authorization_code",
        client_id: restKey,
        redirect_uri,
        code,
      });
      if (clientSecret) params.set("client_secret", clientSecret);

      const tokRes = await fetch("https://kauth.kakao.com/oauth/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded;charset=utf-8" },
        body: params,
      });
      const tokData = await tokRes.json();
      if (!tokRes.ok || !tokData.access_token) {
        return json({ ok: false, error: "kakao_token_exchange_failed", detail: tokData }, 400);
      }

      const expiresAt = new Date(Date.now() + (Number(tokData.expires_in) || 21600) * 1000).toISOString();
      const { error: upErr } = await sb.from("kakao_tokens").upsert({
        id: 1,
        access_token: tokData.access_token,
        refresh_token: tokData.refresh_token || "",
        expires_at: expiresAt,
        updated_at: new Date().toISOString(),
      });
      if (upErr) return json({ ok: false, error: upErr.message }, 500);

      // Send a quick confirmation message to self
      await sendKakaoMemo(tokData.access_token, "[과외숙제했나요?] 카카오톡 알림 연결이 완료됐어요! 이제 학생이 숙제를 마치면 여기로 알려 드릴게요.");
      return json({ ok: true, connected: true, expires_at: expiresAt });
    }

    // 2) Normal notification trigger (student completed homework)
    const body = req.method === "POST" ? await req.json().catch(() => ({})) : {};
    const { data: row, error: readErr } = await sb.from("kakao_tokens").select("*").eq("id", 1).maybeSingle();
    if (readErr || !row) {
      return json({ ok: false, error: "kakao_not_connected" }, 200);
    }

    let accessToken = row.access_token;
    const expiresMs = new Date(row.expires_at).getTime();

    // Auto-refresh token if expired or within 5 minutes of expiry
    if (Date.now() > expiresMs - 5 * 60 * 1000 && row.refresh_token) {
      const rParams = new URLSearchParams({
        grant_type: "refresh_token",
        client_id: restKey,
        refresh_token: row.refresh_token,
      });
      if (clientSecret) rParams.set("client_secret", clientSecret);

      const rRes = await fetch("https://kauth.kakao.com/oauth/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded;charset=utf-8" },
        body: rParams,
      });
      const rData = await rRes.json();
      if (!rRes.ok || !rData.access_token) {
        return json({ ok: false, error: "kakao_refresh_failed", detail: rData }, 401);
      }
      accessToken = rData.access_token;
      const newExpires = new Date(Date.now() + (Number(rData.expires_in) || 21600) * 1000).toISOString();
      await sb.from("kakao_tokens").update({
        access_token: accessToken,
        refresh_token: rData.refresh_token || row.refresh_token,
        expires_at: newExpires,
        updated_at: new Date().toISOString(),
      }).eq("id", 1);
    }

    const studentName = String(body.student_name || "학생");
    const logDate = String(body.log_date || new Date(Date.now() + 9 * 3600 * 1000).toISOString().slice(0, 10));
    const completed = Number(body.completed_count || 0);
    const total = Number(body.total_count || 0);
    const isTest = Boolean(body.test);

    const text = isTest
      ? "[과외숙제했나요?] 카카오톡 알림 테스트예요! 잘 도착했나요? 😊"
      : total > 0
        ? `[과외숙제했나요?] ✅ ${studentName} 학생이 ${logDate} 숙제(${completed}/${total})를 모두 완료했어요!`
        : `[과외숙제했나요?] ✅ ${studentName} 학생이 ${logDate} 숙제를 업로드했어요!`;

    const sendRes = await sendKakaoMemo(accessToken, text);
    return json({ ok: sendRes.ok, status: sendRes.status, detail: sendRes.data }, sendRes.ok ? 200 : 500);
  } catch (err) {
    return json({ ok: false, error: String(err?.message || err) }, 500);
  }
});

async function sendKakaoMemo(accessToken: string, text: string) {
  const templateObj = {
    object_type: "text",
    text,
    link: { web_url: APP_URL, mobile_web_url: APP_URL },
    button_title: "숙제 확인하기",
  };
  const res = await fetch("https://kapi.kakao.com/v2/api/talk/memo/default/send", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/x-www-form-urlencoded;charset=utf-8",
    },
    body: new URLSearchParams({ template_object: JSON.stringify(templateObj) }),
  });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok && data?.result_code === 0, status: res.status, data };
}
