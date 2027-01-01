/* Standalone Supabase adapter for 과외 숙제했어요? (무료 PWA) */
(function () {
  "use strict";

  const SUPABASE_URL = "https://oeucvrhptzvzyjhlcoye.supabase.co";
  const SUPABASE_KEY = "sb_publishable_avjI7oe5R2FvSdE94YLrdQ_RE3DV_26";
  const BUCKET = "homework-files";
  const VAPID_PUBLIC_KEY = "BNgIo2t422XJ5XR9wyTZERex1oGSILHxp3Zcj7ew_uwdqZIT8Zzb9cWWj3pCcOaJpfQl8EhkfhBZNPxjlpeUn6Y";

  function urlBase64ToUint8Array(base64String) {
    const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
    const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
    const raw = atob(base64);
    const arr = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) arr[i] = raw.charCodeAt(i);
    return arr;
  }

  const sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
    },
  });
  window.__sb = sb;

  function makeCode() {
    const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    let out = "";
    for (let i = 0; i < 6; i++) out += chars[Math.floor(Math.random() * chars.length)];
    return out;
  }

  function dataUrlToBlob(input, fallbackMime) {
    if (!input || typeof input !== "string") {
      throw new Error("업로드할 파일 데이터를 읽지 못했어요.");
    }
    let mime = fallbackMime || "application/octet-stream";
    let b64 = input;
    if (input.includes(",")) {
      const parts = input.split(",");
      const mimeMatch = (/:(.*?);/.exec(parts[0] || "") || [])[1];
      if (mimeMatch) mime = mimeMatch;
      b64 = parts[1] || "";
    }
    const bin = atob(b64);
    const arr = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    return new Blob([arr], { type: mime });
  }

  function jsonResp(obj, status) {
    return new Response(JSON.stringify(obj), {
      status: status || 200,
      headers: { "Content-Type": "application/json" },
    });
  }

  async function currentUser() {
    const { data } = await sb.auth.getSession();
    return data && data.session && data.session.user ? data.session.user : null;
  }

  const ME_CACHE_KEY = "gwaoe_me_cache_v1";
  let didServeInitialCache = false;
  function readMeCache(uid) {
    try {
      const raw = localStorage.getItem(ME_CACHE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (parsed && parsed.uid === uid && parsed.data) return parsed.data;
    } catch (e) {}
    return null;
  }
  function writeMeCache(uid, data) {
    try {
      localStorage.setItem(ME_CACHE_KEY, JSON.stringify({ uid, ts: Date.now(), data }));
    } catch (e) {}
  }

  async function fetchBundle(studentId) {
    const [{ data: st }, { data: lessons }, { data: items }, { data: logs }, { data: grades }] = await Promise.all([
      sb.from("students").select("*").eq("id", studentId).single(),
      sb.from("lessons").select("*").eq("student_id", studentId).order("lesson_date").order("start_time"),
      sb.from("daily_items").select("*").eq("student_id", studentId).eq("active", true).order("sort_order").order("id"),
      sb.from("daily_logs").select("*, daily_attachments(*)").eq("student_id", studentId).order("log_date", { ascending: false }),
      sb.from("grades").select("*").eq("student_id", studentId).order("exam_date").order("id"),
    ]);
    if (!st) throw new Error("학생 정보를 찾을 수 없어요.");
    const imgPaths = [];
    for (const l of (logs || [])) {
      for (const a of (l.daily_attachments || [])) {
        if (a.storage_path && (a.mime_type || "").startsWith("image/")) imgPaths.push(a.storage_path);
      }
    }
    const signedMap = {};
    if (imgPaths.length > 0) {
      const { data: signedList } = await sb.storage.from(BUCKET).createSignedUrls(imgPaths, 3600);
      for (const row of (signedList || [])) {
        if (row && row.path && row.signedUrl) signedMap[row.path] = row.signedUrl;
      }
    }
    const normLogs = (logs || []).map((l) => ({
      ...l,
      attachments: (l.daily_attachments || []).map((a) => ({
        id: a.id,
        filename: a.filename,
        mime_type: a.mime_type,
        size_bytes: a.size_bytes,
        uploaded_by_role: a.uploaded_by_role,
        storage_path: a.storage_path,
        thumb_url: signedMap[a.storage_path] || null,
      })),
    }));
    return {
      student: { ...st, linked: !!st.linked_user_id },
      lessons: lessons || [],
      homeworks: [],
      daily_items: (items || []).map((x) => ({ ...x, active: x.active ? 1 : 0 })),
      daily_logs: normLogs,
      grades: grades || [],
    };
  }

  async function handleApi(urlStr, opts) {
    const u = new URL(urlStr, window.location.origin);
    const path = u.pathname.replace(/^\/+/, "").replace(/^.*?api\//, "api/");
    const method = ((opts && opts.method) || "GET").toUpperCase();
    const body = opts && opts.body ? JSON.parse(opts.body) : {};
    const user = await currentUser();
    if (!user) return jsonResp({ error: "로그인이 필요해요." }, 401);

    let roleMeta = (user.user_metadata && user.user_metadata.role) || "";
    if (!roleMeta) {
      try {
        const pendingRole = localStorage.getItem("gwaoe_pending_role_v1");
        if (pendingRole === "member" || pendingRole === "owner") {
          roleMeta = pendingRole;
          sb.auth.updateUser({ data: { role: pendingRole } }).catch(() => {});
          localStorage.removeItem("gwaoe_pending_role_v1");
        }
      } catch (_) {}
    }
    if (!roleMeta) roleMeta = "owner";

    // --- GET api/me ---
    if (path === "api/me" && method === "GET") {
      async function fetchFreshMe() {
        const [{ data: ownStudents }, { data: linkedSelf }] = await Promise.all([
          sb.from("students").select("*").eq("owner_id", user.id).order("id"),
          sb.from("students").select("*").eq("linked_user_id", user.id).maybeSingle(),
        ]);

        if (linkedSelf && (!ownStudents || ownStudents.length === 0 || roleMeta === "member")) {
          startPresence("member", linkedSelf.id);
          const b = await fetchBundle(linkedSelf.id);
          const payload = { role: "member", linked: true, ...b };
          writeMeCache(user.id, payload);
          return payload;
        }
        if (roleMeta === "member") {
          const payload = { role: "member", linked: false };
          writeMeCache(user.id, payload);
          return payload;
        }
        startPresence("owner", null);
        const students = (ownStudents || []).map((s) => ({ ...s, linked: !!s.linked_user_id }));
        let extra = {};
        if (students.length > 0) {
          const reqId = Number(sessionStorage.getItem("tutoring_student_id")) || students[0].id;
          const target = students.find((s) => s.id === reqId) || students[0];
          extra = await fetchBundle(target.id);
        }
        const payload = { role: "owner", students, ...extra };
        writeMeCache(user.id, payload);
        return payload;
      }

      if (!didServeInitialCache) {
        didServeInitialCache = true;
        const cached = readMeCache(user.id);
        if (cached) {
          setTimeout(() => {
            fetchFreshMe().then(() => {
              if (typeof window.loadMe === "function") window.loadMe(true);
            }).catch(() => {});
          }, 80);
          return jsonResp(cached);
        }
      }
      const fresh = await fetchFreshMe();
      return jsonResp(fresh);
    }

    // --- POST api/claim ---
    if (path === "api/claim" && method === "POST") {
      const { data, error } = await sb.rpc("claim_student_code", { p_code: body.code || "" });
      if (error) return jsonResp({ error: error.message }, 400);
      return jsonResp({ ok: true, student: data });
    }

    // --- GET api/all-lessons ---
    if (path === "api/all-lessons" && method === "GET") {
      const { data: sts } = await sb.from("students").select("id,name,subject,color").eq("owner_id", user.id);
      const map = new Map((sts || []).map((s) => [s.id, s]));
      const ids = [...map.keys()];
      if (ids.length === 0) return jsonResp({ lessons: [] });
      const { data: ls } = await sb.from("lessons").select("*").in("student_id", ids).order("lesson_date").order("start_time");
      return jsonResp({
        lessons: (ls || []).map((l) => {
          const s = map.get(l.student_id) || {};
          return { ...l, student_name: s.name || "", student_subject: s.subject || "", student_color: s.color || "#007AFF" };
        }),
      });
    }

    // --- Students CRUD ---
    if (path === "api/students" && method === "POST") {
      const { data, error } = await sb.from("students").insert({
        owner_id: user.id,
        name: (body.name || "").trim(),
        subject: (body.subject || "").trim(),
        goal: (body.goal || "").trim(),
        memo: (body.memo || "").trim(),
        color: body.color || "#007AFF",
        join_code: makeCode(),
      }).select().single();
      if (error) return jsonResp({ error: error.message }, 400);
      return jsonResp({ student: { ...data, linked: false } });
    }

    let m;
    if ((m = /^api\/students\/(\d+)$/.exec(path))) {
      const sid = Number(m[1]);
      if (method === "GET") return jsonResp(await fetchBundle(sid));
      if (method === "PATCH") {
        const patch = {};
        if ("name" in body) patch.name = body.name;
        if ("subject" in body) patch.subject = body.subject;
        if ("goal" in body) patch.goal = body.goal;
        if ("memo" in body) patch.memo = body.memo;
        if ("color" in body) patch.color = body.color;
        if (body.regenerate_code) patch.join_code = makeCode();
        const { data, error } = await sb.from("students").update(patch).eq("id", sid).select().single();
        if (error) return jsonResp({ error: error.message }, 400);
        return jsonResp({ student: { ...data, linked: !!data.linked_user_id } });
      }
      if (method === "DELETE") {
        const { error } = await sb.from("students").delete().eq("id", sid);
        if (error) return jsonResp({ error: error.message }, 400);
        return jsonResp({ ok: true });
      }
    }

    if ((m = /^api\/students\/(\d+)\/goal$/.exec(path)) && method === "PATCH") {
      const sid = Number(m[1]);
      const { data, error } = await sb.from("students").update({ goal: (body.goal || "").trim() }).eq("id", sid).select().single();
      if (error) return jsonResp({ error: error.message }, 400);
      return jsonResp({ student: data });
    }

    // --- Daily items ---
    if ((m = /^api\/students\/(\d+)\/daily-items\/reorder$/.exec(path)) && method === "POST") {
      const order = body.order || [];
      for (let i = 0; i < order.length; i++) {
        await sb.from("daily_items").update({ sort_order: i + 1 }).eq("id", order[i]);
      }
      return jsonResp({ ok: true });
    }

    if ((m = /^api\/students\/(\d+)\/daily-items$/.exec(path)) && method === "POST") {
      const sid = Number(m[1]);
      const { data: existing } = await sb.from("daily_items").select("sort_order").eq("student_id", sid);
      const maxOrder = (existing || []).reduce((acc, x) => Math.max(acc, x.sort_order || 0), 0);
      const { data, error } = await sb.from("daily_items").insert({
        student_id: sid,
        title: (body.title || "").trim(),
        sort_order: maxOrder + 1,
        active: true,
        only_date: body.only_date || null,
      }).select().single();
      if (error) return jsonResp({ error: error.message }, 400);
      return jsonResp({ item: data });
    }

    if ((m = /^api\/daily-items\/(\d+)$/.exec(path))) {
      const iid = Number(m[1]);
      if (method === "PATCH") {
        const { data, error } = await sb.from("daily_items").update({ title: (body.title || "").trim() }).eq("id", iid).select().single();
        if (error) return jsonResp({ error: error.message }, 400);
        return jsonResp({ item: data });
      }
      if (method === "DELETE") {
        await sb.from("daily_items").update({ active: false }).eq("id", iid);
        return jsonResp({ ok: true });
      }
    }

    // --- Daily logs & uploads ---
    if (path === "api/daily-logs/stamp" && method === "POST") {
      const { data: item } = await sb.from("daily_items").select("student_id").eq("id", body.item_id).single();
      if (!item) return jsonResp({ error: "숙제 항목을 찾을 수 없어요." }, 404);
      const row = {
        student_id: item.student_id,
        item_id: body.item_id,
        log_date: body.log_date,
        stamped: "stamped" in body ? !!body.stamped : true,
        status: body.status || "checked",
        note: "note" in body ? body.note : "",
        stamped_at: new Date().toISOString(),
      };
      const { data, error } = await sb.from("daily_logs").upsert(row, { onConflict: "item_id,log_date" }).select().single();
      if (error) return jsonResp({ error: error.message }, 400);
      return jsonResp({ log: data });
    }

    if (path === "api/daily-logs/upload" && method === "POST") {
      const { data: item } = await sb.from("daily_items").select("student_id").eq("id", body.item_id).single();
      if (!item) return jsonResp({ error: "숙제 항목을 찾을 수 없어요." }, 404);
      const { data: log, error: lerr } = await sb.from("daily_logs").upsert({
        student_id: item.student_id,
        item_id: body.item_id,
        log_date: body.log_date,
        stamped: true,
        status: "stamped",
        stamped_at: new Date().toISOString(),
      }, { onConflict: "item_id,log_date" }).select().single();
      if (lerr) return jsonResp({ error: lerr.message }, 400);

      const safeName = (body.filename || "file").replace(/[^a-zA-Z0-9._-]/g, "_");
      const storagePath = `${item.student_id}/${Date.now()}_${safeName}`;
      const rawData = body.data_base64 || body.data_url || body.dataUrl;
      const blob = dataUrlToBlob(rawData, body.mime_type);
      const { error: uerr } = await sb.storage.from(BUCKET).upload(storagePath, blob, { contentType: body.mime_type || blob.type, upsert: false });
      if (uerr) return jsonResp({ error: "저장소 업로드 오류: " + uerr.message }, 400);

      const { data: att, error: aerr } = await sb.from("daily_attachments").insert({
        log_id: log.id,
        student_id: item.student_id,
        uploaded_by_role: roleMeta === "member" ? "member" : "owner",
        filename: body.filename || safeName,
        mime_type: body.mime_type || blob.type,
        size_bytes: blob.size,
        storage_path: storagePath,
      }).select().single();
      if (aerr) return jsonResp({ error: aerr.message }, 400);

      // Fire-and-forget KakaoTalk notification when a student completes ALL daily items for that date
      (async () => {
        try {
          if (roleMeta !== "member") return;
          const [{ data: stInfo }, { data: activeItems }, { data: todayLogs }] = await Promise.all([
            sb.from("students").select("name").eq("id", item.student_id).single(),
            sb.from("daily_items").select("id").eq("student_id", item.student_id).eq("active", true),
            sb.from("daily_logs").select("item_id, stamped").eq("student_id", item.student_id).eq("log_date", body.log_date),
          ]);
          const total = (activeItems || []).length;
          if (total === 0) return;
          const stampedIds = new Set((todayLogs || []).filter((l) => l.stamped).map((l) => l.item_id));
          const completed = (activeItems || []).filter((it) => stampedIds.has(it.id)).length;
          if (completed < total) return;
          const payload = JSON.stringify({
            mode: "owner_notify",
            student_id: item.student_id,
            student_name: (stInfo && stInfo.name) || "학생",
            log_date: body.log_date,
            completed_count: completed,
            total_count: total,
          });
          await origFetch(`${SUPABASE_URL}/functions/v1/send-homework-reminders`, {
            method: "POST",
            headers: { "Content-Type": "application/json", apikey: SUPABASE_KEY },
            body: payload,
          });
        } catch (_) {}
      })();

      return jsonResp({ attachment: att });
    }

    if ((m = /^api\/daily-attachments\/(\d+)$/.exec(path))) {
      const aid = Number(m[1]);
      const { data: att } = await sb.from("daily_attachments").select("*").eq("id", aid).single();
      if (!att) return jsonResp({ error: "파일을 찾을 수 없어요." }, 404);
      if (method === "GET") {
        const { data: signed, error } = await sb.storage.from(BUCKET).createSignedUrl(att.storage_path, 3600);
        if (error) return jsonResp({ error: error.message }, 400);
        return jsonResp({ ...att, data_url: signed.signedUrl });
      }
      if (method === "DELETE") {
        await sb.storage.from(BUCKET).remove([att.storage_path]);
        await sb.from("daily_attachments").delete().eq("id", aid);
        return jsonResp({ ok: true });
      }
    }

    // --- Lessons ---
    if ((m = /^api\/students\/(\d+)\/lessons\/bulk$/.exec(path)) && method === "POST") {
      const sid = Number(m[1]);
      const rows = (body.dates || []).map((dt, idx) => ({
        student_id: sid,
        lesson_date: dt,
        start_time: body.start_time || "",
        duration_min: Number(body.duration_min) || 60,
        topic: body.topic || "",
        notes: body.notes || "",
        status: "scheduled",
        series_id: body.series_id || `s_${Date.now()}`,
        session_no: body.assign_session_no ? ((idx % 8) + 1) : null,
      }));
      if (rows.length === 0) return jsonResp({ error: "생성할 날짜가 없어요." }, 400);
      const { data, error } = await sb.from("lessons").insert(rows).select();
      if (error) return jsonResp({ error: error.message }, 400);
      return jsonResp({ lessons: data });
    }

    if ((m = /^api\/students\/(\d+)\/lessons$/.exec(path)) && method === "POST") {
      const sid = Number(m[1]);
      const { data, error } = await sb.from("lessons").insert({
        student_id: sid,
        lesson_date: body.lesson_date,
        start_time: body.start_time || "",
        duration_min: Number(body.duration_min) || 60,
        topic: body.topic || "",
        notes: body.notes || "",
        status: body.status || "scheduled",
        session_no: body.session_no ? Number(body.session_no) : null,
      }).select().single();
      if (error) return jsonResp({ error: error.message }, 400);
      return jsonResp({ lesson: data });
    }

    if ((m = /^api\/lessons\/(\d+)$/.exec(path))) {
      const lid = Number(m[1]);
      if (method === "PATCH") {
        const patch = {};
        ["lesson_date", "start_time", "duration_min", "topic", "notes", "status", "session_no"].forEach((k) => {
          if (k in body) patch[k] = body[k];
        });
        const { data, error } = await sb.from("lessons").update(patch).eq("id", lid).select().single();
        if (error) return jsonResp({ error: error.message }, 400);
        return jsonResp({ lesson: data });
      }
      if (method === "DELETE") {
        const scope = u.searchParams.get("scope") || "single";
        const { data: target } = await sb.from("lessons").select("*").eq("id", lid).single();
        if (target && target.series_id && scope === "series") {
          await sb.from("lessons").delete().eq("series_id", target.series_id);
        } else if (target && target.series_id && scope === "future") {
          await sb.from("lessons").delete().eq("series_id", target.series_id).gte("lesson_date", target.lesson_date);
        } else {
          await sb.from("lessons").delete().eq("id", lid);
        }
        return jsonResp({ ok: true });
      }
    }

    // --- Grades ---
    if ((m = /^api\/students\/(\d+)\/grades$/.exec(path)) && method === "POST") {
      const sid = Number(m[1]);
      const { data, error } = await sb.from("grades").insert({
        student_id: sid,
        category: body.category,
        exam_name: (body.exam_name || "").trim(),
        exam_date: body.exam_date,
        score: body.score === "" || body.score === null ? null : Number(body.score),
        grade_level: body.grade_level === "" || body.grade_level === null ? null : Number(body.grade_level),
        comment: (body.comment || "").trim(),
      }).select().single();
      if (error) return jsonResp({ error: error.message }, 400);
      return jsonResp({ grade: data });
    }

    if ((m = /^api\/grades\/(\d+)$/.exec(path))) {
      const gid = Number(m[1]);
      if (method === "PATCH") {
        const { data, error } = await sb.from("grades").update({
          category: body.category,
          exam_name: (body.exam_name || "").trim(),
          exam_date: body.exam_date,
          score: body.score === "" || body.score === null ? null : Number(body.score),
          grade_level: body.grade_level === "" || body.grade_level === null ? null : Number(body.grade_level),
          comment: (body.comment || "").trim(),
        }).eq("id", gid).select().single();
        if (error) return jsonResp({ error: error.message }, 400);
        return jsonResp({ grade: data });
      }
      if (method === "DELETE") {
        await sb.from("grades").delete().eq("id", gid);
        return jsonResp({ ok: true });
      }
    }

    return jsonResp({ error: "지원하지 않는 요청이에요: " + path }, 404);
  }

  // Intercept relative api/... fetch calls cleanly
  const origFetch = window.fetch.bind(window);
  window.fetch = function (input, init) {
    const urlStr = typeof input === "string" ? input : (input && input.url) || "";
    if (/^(?:\.\/|\/)?api\//.test(urlStr)) {
      return handleApi(urlStr, init).catch((err) => jsonResp({ error: err.message || "오류가 발생했어요." }, 500));
    }
    return origFetch(input, init);
  };

  // Auth overlay UI (iOS Messages white + #007AFF blue)
  function mountAuthOverlay() {
    if (document.getElementById("sb-auth-overlay")) return;
    const wrap = document.createElement("div");
    wrap.id = "sb-auth-overlay";
    wrap.style.cssText = "position:fixed;inset:0;z-index:9999;background:#F2F2F7;display:flex;align-items:center;justify-content:center;padding:20px;font-family:-apple-system,'Apple SD Gothic Neo',sans-serif;";
    wrap.innerHTML = `
      <div style="width:100%;max-width:380px;background:#fff;border-radius:20px;padding:24px 20px;box-shadow:0 10px 30px rgba(0,0,0,0.08);display:flex;flex-direction:column;gap:14px;">
        <div style="text-align:center;">
          <div style="font-size:22px;font-weight:800;color:#111827;">과외숙제했나요?</div>
          <div style="font-size:13px;color:#6B7280;margin-top:4px;">실시간 동기화 · 학생별 비공개 보호</div>
        </div>
        <div style="display:flex;background:#F2F2F7;border-radius:10px;padding:3px;gap:3px;">
          <button id="sb-tab-in" type="button" style="flex:1;border:0;border-radius:8px;padding:8px;font-weight:700;font-size:13.5px;background:#fff;color:#007AFF;cursor:pointer;">로그인</button>
          <button id="sb-tab-up" type="button" style="flex:1;border:0;border-radius:8px;padding:8px;font-weight:700;font-size:13.5px;background:transparent;color:#6B7280;cursor:pointer;">회원가입</button>
        </div>
        <div id="sb-role-row" style="display:none;gap:8px;">
          <label id="sb-role-owner-lbl" style="flex:1;display:flex;align-items:center;justify-content:center;text-align:center;padding:11px 8px;border:1.5px solid #007AFF;background:#EBF4FF;border-radius:10px;font-size:13.5px;font-weight:700;color:#007AFF;cursor:pointer;touch-action:manipulation;-webkit-tap-highlight-color:transparent;">
            <input type="radio" name="sb-role" value="owner" checked style="display:none;">선생님
          </label>
          <label id="sb-role-member-lbl" style="flex:1;display:flex;align-items:center;justify-content:center;text-align:center;padding:11px 8px;border:1.5px solid #D1D5DB;background:#fff;border-radius:10px;font-size:13.5px;font-weight:700;color:#374151;cursor:pointer;touch-action:manipulation;-webkit-tap-highlight-color:transparent;">
            <input type="radio" name="sb-role" value="member" style="display:none;">학생
          </label>
        </div>
        <form id="sb-form" autocomplete="on" style="display:flex;flex-direction:column;gap:12px;">
          <input id="sb-email" name="email" type="email" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" placeholder="이메일" style="width:100%;box-sizing:border-box;padding:12px 13px;border:1px solid #D1D5DB;border-radius:12px;font-size:15px;">
          <input id="sb-pw" name="password" type="password" autocomplete="current-password" placeholder="비밀번호 (6자 이상)" style="width:100%;box-sizing:border-box;padding:12px 13px;border:1px solid #D1D5DB;border-radius:12px;font-size:15px;">
          <div id="sb-msg" style="font-size:12.5px;color:#DC2626;min-height:16px;text-align:center;"></div>
          <button id="sb-submit" type="submit" style="width:100%;border:0;border-radius:12px;padding:13px;background:#007AFF;color:#fff;font-size:15px;font-weight:700;cursor:pointer;touch-action:manipulation;">로그인</button>
          <div style="display:flex;align-items:center;gap:8px;margin:2px 0;">
            <div style="flex:1;height:1px;background:#E5E7EB;"></div>
            <span style="font-size:11.5px;color:#9CA3AF;">또는</span>
            <div style="flex:1;height:1px;background:#E5E7EB;"></div>
          </div>
          <button id="sb-kakao-btn" type="button" style="width:100%;border:0;border-radius:12px;padding:13px;background:#FEE500;color:#191919;font-size:14.5px;font-weight:700;cursor:pointer;display:flex;align-items:center;justify-content:center;gap:6px;touch-action:manipulation;">💬 카카오로 계속하기</button>
          <div style="font-size:11.5px;color:#8B95A1;text-align:center;line-height:1.4;">아이폰/갤럭시 암호·생체인증 저장하면 다음부터 1탭 로그인돼요.</div>
        </form>
      </div>`;
    document.body.appendChild(wrap);

    let mode = "in";
    const tabIn = wrap.querySelector("#sb-tab-in");
    const tabUp = wrap.querySelector("#sb-tab-up");
    const roleRow = wrap.querySelector("#sb-role-row");
    const submitBtn = wrap.querySelector("#sb-submit");
    const msg = wrap.querySelector("#sb-msg");

    const pwInput = wrap.querySelector("#sb-pw");
    const form = wrap.querySelector("#sb-form");
    const kakaoBtn = wrap.querySelector("#sb-kakao-btn");
    const ownerLbl = wrap.querySelector("#sb-role-owner-lbl");
    const memberLbl = wrap.querySelector("#sb-role-member-lbl");
    const roleInputs = wrap.querySelectorAll("input[name='sb-role']");

    function syncRoleUI() {
      const selected = (wrap.querySelector("input[name='sb-role']:checked") || {}).value || "owner";
      const isOwner = selected === "owner";
      ownerLbl.style.borderColor = isOwner ? "#007AFF" : "#D1D5DB";
      ownerLbl.style.background = isOwner ? "#EBF4FF" : "#fff";
      ownerLbl.style.color = isOwner ? "#007AFF" : "#374151";
      memberLbl.style.borderColor = !isOwner ? "#007AFF" : "#D1D5DB";
      memberLbl.style.background = !isOwner ? "#EBF4FF" : "#fff";
      memberLbl.style.color = !isOwner ? "#007AFF" : "#374151";
    }
    roleInputs.forEach((inp) => inp.addEventListener("change", syncRoleUI));
    ownerLbl.addEventListener("click", () => {
      const r = ownerLbl.querySelector("input");
      if (r) r.checked = true;
      syncRoleUI();
    });
    memberLbl.addEventListener("click", () => {
      const r = memberLbl.querySelector("input");
      if (r) r.checked = true;
      syncRoleUI();
    });
    syncRoleUI();

    function setMode(m) {
      mode = m;
      msg.textContent = "";
      tabIn.style.background = m === "in" ? "#fff" : "transparent";
      tabIn.style.color = m === "in" ? "#007AFF" : "#6B7280";
      tabUp.style.background = m === "up" ? "#fff" : "transparent";
      tabUp.style.color = m === "up" ? "#007AFF" : "#6B7280";
      roleRow.style.display = m === "up" ? "flex" : "none";
      submitBtn.textContent = m === "in" ? "로그인" : "가입하고 시작하기";
      pwInput.setAttribute("autocomplete", m === "in" ? "current-password" : "new-password");
    }
    tabIn.onclick = () => setMode("in");
    tabUp.onclick = () => setMode("up");

    if (kakaoBtn) {
      kakaoBtn.onclick = async () => {
        try {
          const selectedRole = (wrap.querySelector("input[name='sb-role']:checked") || {}).value || "member";
          try { localStorage.setItem("gwaoe_pending_role_v1", mode === "up" ? selectedRole : ""); } catch (_) {}
          msg.style.color = "#6B7280";
          msg.textContent = "카카오 로그인으로 이동 중...";
          kakaoBtn.disabled = true;
          const { error } = await sb.auth.signInWithOAuth({
            provider: "kakao",
            options: {
              redirectTo: window.location.origin + window.location.pathname + window.location.search,
              scopes: "profile_nickname",
            },
          });
          if (error) {
            msg.style.color = "#DC2626";
            msg.textContent = "카카오 로그인 설정이 아직 필요해요: " + error.message;
            kakaoBtn.disabled = false;
          }
        } catch (err) {
          msg.style.color = "#DC2626";
          msg.textContent = String((err && err.message) || err);
          kakaoBtn.disabled = false;
        }
      };
    }

    let submitting = false;
    async function handleAuthSubmit(e) {
      if (e && e.preventDefault) e.preventDefault();
      if (submitting) return;
      const email = wrap.querySelector("#sb-email").value.trim();
      const password = wrap.querySelector("#sb-pw").value;
      if (!email || password.length < 6) {
        msg.style.color = "#DC2626";
        msg.textContent = "이메일과 비밀번호(6자 이상)를 입력해 주세요.";
        return;
      }
      submitting = true;
      submitBtn.disabled = true;
      msg.style.color = "#6B7280";
      msg.textContent = "처리 중...";
      try {
        if (mode === "in") {
          const { error } = await sb.auth.signInWithPassword({ email, password });
          if (error) { msg.style.color = "#DC2626"; msg.textContent = error.message; submitBtn.disabled = false; submitting = false; return; }
          window.location.reload();
        } else {
          const role = (wrap.querySelector("input[name='sb-role']:checked") || {}).value || "owner";
          const { error } = await sb.auth.signUp({ email, password, options: { data: { role } } });
          if (error) { msg.style.color = "#DC2626"; msg.textContent = error.message; submitBtn.disabled = false; submitting = false; return; }
          msg.style.color = "#007AFF";
          msg.textContent = "가입 완료! 이메일 확인이 켜져 있다면 메일함에서 인증 후 로그인해 주세요.";
          submitBtn.disabled = false;
          submitting = false;
          setTimeout(() => setMode("in"), 1200);
        }
      } catch (err) {
        msg.style.color = "#DC2626";
        msg.textContent = String((err && err.message) || err);
        submitBtn.disabled = false;
        submitting = false;
      }
    }
    form.onsubmit = handleAuthSubmit;
    submitBtn.onclick = handleAuthSubmit;
  }

  function mountLogoutChip() {
    if (document.getElementById("sb-inline-bar")) return;

    const bar = document.createElement("div");
    bar.id = "sb-inline-bar";
    bar.style.cssText = "display:flex;align-items:center;justify-content:flex-end;gap:10px;padding:0 2px 6px;font-family:-apple-system,'Apple SD Gothic Neo',sans-serif;";

    const pushBtn = document.createElement("button");
    pushBtn.id = "sb-push-btn";
    pushBtn.type = "button";
    const BELL_SVG = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/></svg>';
    const GEAR_SVG = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.01a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>';
    function setPushBtnState(isOn) {
      pushBtn.classList.toggle("on", Boolean(isOn));
      pushBtn.setAttribute("aria-label", isOn ? "알림 켜짐" : "알림 켜기");
      pushBtn.innerHTML =
        '<span style="display:inline-flex;align-items:center;gap:6px;">' +
        BELL_SVG +
        '<span>' + (isOn ? "알림 켜짐" : "알림 켜기") + '</span></span>' +
        '<span style="font-size:11px;font-weight:700;opacity:0.85;">' + (isOn ? "ON" : "OFF") + '</span>';
    }
    pushBtn.className = "settings-notif-btn";
    pushBtn.style.cssText = "";
    setPushBtnState(false);

    async function refreshPushLabel() {
      try {
        if (!("serviceWorker" in navigator) || !("PushManager" in window)) return;
        const reg = await navigator.serviceWorker.ready;
        const sub = await reg.pushManager.getSubscription();
        if (sub && Notification.permission === "granted") {
          setPushBtnState(true);
        }
      } catch (e) {}
    }
    refreshPushLabel();

    pushBtn.onclick = async () => {
      if (!("Notification" in window) || !("serviceWorker" in navigator) || !("PushManager" in window)) {
        alert("아이폰은 Safari에서 '홈 화면에 추가'한 웹앱으로 열어야 푸시 알림을 켤 수 있어요! (iOS 16.4 이상)");
        return;
      }
      const user = await currentUser();
      if (!user) return;
      const perm = await Notification.requestPermission();
      if (perm !== "granted") {
        alert("알림 권한이 허용되지 않았어요. 아이폰 설정 → 알림 → 과외숙제했나요?에서 허용해 주세요.");
        return;
      }
      try {
        const reg = await navigator.serviceWorker.ready;
        const sub = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(VAPID_PUBLIC_KEY),
        });
        const j = sub.toJSON();
        const { data: linked } = await sb.from("students").select("id").eq("linked_user_id", user.id).maybeSingle();
        const { error } = await sb.from("push_subscriptions").upsert({
          user_id: user.id,
          student_id: linked ? linked.id : null,
          endpoint: j.endpoint,
          p256dh: j.keys.p256dh,
          auth: j.keys.auth,
          enabled: true,
          updated_at: new Date().toISOString(),
        }, { onConflict: "endpoint" });
        if (error) { alert("알림 저장 실패: " + error.message); return; }
        setPushBtnState(true);
        alert("숙제 리마인드 알림이 켜졌어요!");
      } catch (err) {
        alert("알림 설정 중 오류: " + (err.message || err));
      }
    };

    const sep = document.createElement("span");
    sep.textContent = "·";
    sep.style.cssText = "color:#CBD5E1;font-size:12px;";

    const btn = document.createElement("button");
    btn.id = "sb-logout-btn";
    btn.type = "button";
    btn.textContent = "로그아웃";
    btn.style.cssText = "border:none;background:transparent;color:#8B95A1;font-size:12px;font-weight:600;padding:4px 2px;cursor:pointer;";
    btn.onclick = async () => {
      await sb.auth.signOut();
      try { localStorage.removeItem(ME_CACHE_KEY); } catch (e) {}
      sessionStorage.clear();
      window.location.reload();
    };

    const ACCENTS = [
      { id: "blue",     name: "블루",     main: "#3182F6", bg: "#EBF4FF", soft: "#93C5FD", mid: "#60A5FA" },
      { id: "mono",     name: "블랙",     main: "#191F28", bg: "#F2F4F6", soft: "#9CA3AF", mid: "#4E5968" },
      { id: "green",    name: "그린",     main: "#0F8A4D", bg: "#EAF7F0", soft: "#86EFAC", mid: "#22A363" },
      { id: "purple",   name: "퍼플",     main: "#7C5CFA", bg: "#F2EFFF", soft: "#C4B5FD", mid: "#957DFC" },
      { id: "coral",    name: "코랄",     main: "#E85D75", bg: "#FEEEF1", soft: "#FDA4AF", mid: "#EF768B" },
      { id: "burgundy", name: "버건디",   main: "#8C2D47", bg: "#F8EDF0", soft: "#D4A1AE", mid: "#A94A64" },
    ];
    const ACCENT_KEY = "gwaoe_accent_v1";
    function applyAccent(id) {
      const a = ACCENTS.find(x => x.id === id) || ACCENTS[0];
      const r = document.documentElement.style;
      document.documentElement.dataset.accent = a.id;
      r.setProperty("--accent", a.main, "important");
      r.setProperty("--accent-bg", a.bg, "important");
      r.setProperty("--accent-soft", a.soft, "important");
      r.setProperty("--accent-mid", a.mid, "important");
      r.setProperty("--key", a.main, "important");
      r.setProperty("--blue", a.main, "important");
      r.setProperty("--blue-bg", a.bg, "important");
      r.setProperty("--amber", a.main, "important");
      r.setProperty("--amber-bg", a.bg, "important");
      try { localStorage.setItem(ACCENT_KEY, a.id); } catch (_) {}
      document.querySelectorAll(".accent-opt").forEach(el => {
        el.classList.toggle("active", el.dataset.accentId === a.id);
      });
      if (pushBtn.getAttribute("aria-label") === "알림 켜짐") {
        setPushBtnState(true);
      }
    }
    const savedAccent = (() => { try { return localStorage.getItem(ACCENT_KEY) || "blue"; } catch (_) { return "blue"; } })();

    const swatchBtn = document.createElement("button");
    swatchBtn.id = "accent-swatch-btn";
    swatchBtn.type = "button";
    swatchBtn.setAttribute("aria-label", "설정");
    swatchBtn.innerHTML = GEAR_SVG;

    const popover = document.createElement("div");
    popover.id = "accent-popover";
    popover.className = "hidden";
    popover.onclick = (e) => e.stopPropagation();

    const notifSec = document.createElement("div");
    const notifLbl = document.createElement("div");
    notifLbl.className = "settings-sec-label";
    notifLbl.textContent = "알림";
    notifSec.appendChild(notifLbl);
    notifSec.appendChild(pushBtn);
    popover.appendChild(notifSec);

    const div1 = document.createElement("div");
    div1.className = "settings-divider";
    popover.appendChild(div1);

    const colorSec = document.createElement("div");
    const colorLbl = document.createElement("div");
    colorLbl.className = "settings-sec-label";
    colorLbl.textContent = "포인트 컬러";
    colorSec.appendChild(colorLbl);
    const accentRow = document.createElement("div");
    accentRow.className = "accent-row";
    ACCENTS.forEach(a => {
      const dot = document.createElement("button");
      dot.type = "button";
      dot.className = "accent-opt";
      dot.dataset.accentId = a.id;
      dot.title = a.name;
      dot.setAttribute("aria-label", a.name);
      dot.style.background = a.main;
      dot.onclick = (e) => {
        e.stopPropagation();
        applyAccent(a.id);
      };
      accentRow.appendChild(dot);
    });
    colorSec.appendChild(accentRow);
    popover.appendChild(colorSec);

    const FONT_SIZES = [
      { id: "xs", label: "더작게", zoom: "0.90" },
      { id: "sm", label: "작게",   zoom: "0.95" },
      { id: "md", label: "보통",   zoom: "1" },
      { id: "lg", label: "크게",   zoom: "1.07" },
      { id: "xl", label: "더크게", zoom: "1.14" },
    ];
    const FONT_KEY = "gwaoe_font_v1";
    function applyFontSize(id) {
      const f = FONT_SIZES.find(x => x.id === id) || FONT_SIZES[2];
      const appEl = document.getElementById("app");
      if (appEl) appEl.style.zoom = f.zoom;
      document.documentElement.dataset.fontScale = f.id;
      try { localStorage.setItem(FONT_KEY, f.id); } catch (_) {}
      popover.querySelectorAll(".font-opt").forEach(el => {
        el.classList.toggle("active", el.dataset.fontId === f.id);
      });
    }
    const fontSec = document.createElement("div");
    const fontLbl = document.createElement("div");
    fontLbl.className = "settings-sec-label";
    fontLbl.textContent = "글자 크기";
    fontSec.appendChild(fontLbl);
    const fontRow = document.createElement("div");
    fontRow.className = "font-row";
    FONT_SIZES.forEach(f => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "font-opt";
      b.dataset.fontId = f.id;
      b.textContent = f.label;
      b.onclick = (e) => {
        e.stopPropagation();
        applyFontSize(f.id);
      };
      fontRow.appendChild(b);
    });
    fontSec.appendChild(fontRow);
    popover.appendChild(fontSec);
    const savedFont = (() => { try { return localStorage.getItem(FONT_KEY) || "md"; } catch (_) { return "md"; } })();

    const shapeSec = document.createElement("div");
    const shapeLbl = document.createElement("div");
    shapeLbl.className = "settings-sec-label";
    shapeLbl.textContent = "모양";
    shapeSec.appendChild(shapeLbl);
    const SHAPE_KEY = "gwaoe_shape_v1";
    function applyShape(mode) {
      const m = mode === "sharp" ? "sharp" : "round";
      document.documentElement.dataset.shape = m;
      try { localStorage.setItem(SHAPE_KEY, m); } catch (_) {}
      popover.querySelectorAll(".shape-opt").forEach(el => {
        el.classList.toggle("active", el.dataset.shapeMode === m);
      });
    }
    const shapeRow = document.createElement("div");
    shapeRow.className = "shape-row";
    [
      { id: "round", label: "둥글게", icon: '<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="2" y="2" width="12" height="12" rx="5"/></svg>' },
      { id: "sharp", label: "각지게", icon: '<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="2" y="2" width="12" height="12" rx="0.8"/></svg>' },
    ].forEach(s => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "shape-opt";
      b.dataset.shapeMode = s.id;
      b.innerHTML = s.icon + "<span>" + s.label + "</span>";
      b.onclick = (e) => {
        e.stopPropagation();
        applyShape(s.id);
      };
      shapeRow.appendChild(b);
    });
    shapeSec.appendChild(shapeRow);
    popover.appendChild(shapeSec);

    const savedShape = (() => { try { return localStorage.getItem(SHAPE_KEY) || "round"; } catch (_) { return "round"; } })();
    const INBOX_SEEN_KEY = "gwaoe_notif_seen_v1";
    const INBOX_DISMISSED_KEY = "gwaoe_notif_dismissed_v1";
    function getDismissedIds() {
      try { return new Set(JSON.parse(localStorage.getItem(INBOX_DISMISSED_KEY) || "[]")); } catch (_) { return new Set(); }
    }
    function saveDismissedIds(set) {
      try {
        const arr = [...set].slice(-200);
        localStorage.setItem(INBOX_DISMISSED_KEY, JSON.stringify(arr));
      } catch (_) {}
    }
    const inboxBtn = document.createElement("button");
    inboxBtn.id = "owner-inbox-btn";
    inboxBtn.type = "button";
    inboxBtn.className = "hidden";
    inboxBtn.setAttribute("aria-label", "숙제 완료 알림함");
    inboxBtn.innerHTML =
      '<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="4" width="20" height="16" rx="2"/><path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7"/></svg>' +
      '<span id="owner-inbox-dot" class="hidden"></span>';

    const inboxPopover = document.createElement("div");
    inboxPopover.id = "owner-inbox-popover";
    inboxPopover.className = "hidden";
    inboxPopover.onclick = (e) => e.stopPropagation();

    function formatNotifTime(iso) {
      if (!iso) return "";
      const d = new Date(iso);
      if (isNaN(d.getTime())) return "";
      const diffMin = Math.floor((Date.now() - d.getTime()) / 60000);
      if (diffMin < 1) return "방금 전";
      if (diffMin < 60) return `${diffMin}분 전`;
      const now = new Date();
      const hh = String(d.getHours()).padStart(2, "0");
      const mm = String(d.getMinutes()).padStart(2, "0");
      if (d.toDateString() === now.toDateString()) return `오늘 ${hh}:${mm}`;
      return `${d.getMonth() + 1}/${d.getDate()} ${hh}:${mm}`;
    }

    async function loadOwnerInbox(renderList) {
      try {
        const { data: sessionData } = await sb.auth.getSession();
        const roleMeta = sessionData?.session?.user?.user_metadata?.role || "owner";
        if (!sessionData?.session || roleMeta !== "owner") {
          inboxBtn.classList.add("hidden");
          return;
        }
        inboxBtn.classList.remove("hidden");

        const { data: logs, error: logsErr } = await sb
          .from("daily_logs")
          .select("*")
          .eq("stamped", true)
          .order("id", { ascending: false })
          .limit(150);

        if (logsErr) {
          if (renderList) {
            inboxPopover.innerHTML = '<div class="inbox-head"><span>숙제 완료 알림</span></div><div class="inbox-empty">알림을 불러오지 못했어요.</div>';
          }
          return;
        }

        const allLogs = logs || [];
        const allStIds = [...new Set(allLogs.map(r => r.student_id).filter(Boolean))];
        const [{ data: sts }, { data: allItems }] = allStIds.length > 0
          ? await Promise.all([
              sb.from("students").select("id, name").in("id", allStIds),
              sb.from("daily_items").select("id, student_id, only_date, active").eq("active", true).in("student_id", allStIds),
            ])
          : [{ data: [] }, { data: [] }];
        const stMap = Object.fromEntries((sts || []).map(x => [x.id, x.name]));

        // Group stamped logs by (student_id, log_date) and keep only FULLY completed days
        const groupsMap = new Map();
        allLogs.forEach(r => {
          const key = `${r.student_id}::${r.log_date}`;
          if (!groupsMap.has(key)) {
            groupsMap.set(key, {
              key: `all:${key}`,
              student_id: r.student_id,
              log_date: r.log_date,
              stampedIds: new Set(),
              maxId: 0,
              latestAt: null,
            });
          }
          const g = groupsMap.get(key);
          g.stampedIds.add(r.item_id);
          const rid = Number(r.id) || 0;
          if (rid >= g.maxId) {
            g.maxId = rid;
            g.latestAt = r.stamped_at || r.updated_at || r.created_at || g.latestAt;
          }
        });

        const completedDays = [];
        groupsMap.forEach(g => {
          const dueItems = (allItems || []).filter(
            it => it.student_id === g.student_id && it.active && (!it.only_date || it.only_date === g.log_date)
          );
          const total = dueItems.length;
          if (total === 0) return;
          const completed = dueItems.filter(it => g.stampedIds.has(it.id)).length;
          if (completed >= total) {
            completedDays.push({ ...g, completed, total });
          }
        });
        completedDays.sort((a, b) => b.maxId - a.maxId);

        const dismissed = getDismissedIds();
        const list = completedDays.filter(r => !dismissed.has(r.key));
        const seenAt = Number(localStorage.getItem(INBOX_SEEN_KEY) || "0");
        const newestId = list.reduce((mx, r) => Math.max(mx, r.maxId), 0);
        const dot = document.getElementById("owner-inbox-dot");
        if (dot) dot.classList.toggle("hidden", !(newestId > seenAt && list.length > 0));

        if (!renderList) return;
        inboxPopover.innerHTML = "";
        const head = document.createElement("div");
        head.className = "inbox-head";
        const headTitle = document.createElement("span");
        headTitle.textContent = "숙제 완료 알림";
        head.appendChild(headTitle);
        if (list.length > 0) {
          const clearBtn = document.createElement("button");
          clearBtn.type = "button";
          clearBtn.className = "inbox-clear-all";
          clearBtn.textContent = "전체 지우기";
          clearBtn.onclick = (e) => {
            e.stopPropagation();
            const d = getDismissedIds();
            list.forEach(r => d.add(r.key));
            saveDismissedIds(d);
            loadOwnerInbox(true);
          };
          head.appendChild(clearBtn);
        }
        inboxPopover.appendChild(head);

        if (list.length === 0) {
          const empty = document.createElement("div");
          empty.className = "inbox-empty";
          empty.textContent = "아직 숙제를 모두 완료한 알림이 없어요.";
          inboxPopover.appendChild(empty);
          return;
        }

        const body = document.createElement("div");
        body.className = "inbox-list";
        list.forEach(r => {
          const isUnread = r.maxId > seenAt;
          const wrapRow = document.createElement("div");
          wrapRow.className = "inbox-item-wrap" + (isUnread ? " unread" : "");
          const row = document.createElement("button");
          row.type = "button";
          row.className = "inbox-item";
          const name = stMap[r.student_id] || "학생";
          row.innerHTML =
            '<div class="inbox-item-top" style="display:flex;align-items:center;justify-content:space-between;gap:8px;width:100%;"><strong>' + name + ' 학생</strong><span style="flex-shrink:0;">' + formatNotifTime(r.latestAt) + '</span></div>' +
            '<div class="inbox-item-desc">' + r.log_date + ' · 숙제 모두 완료! (' + r.completed + '/' + r.total + ')</div>';
          row.onclick = () => {
            inboxPopover.classList.add("hidden");
            if (window.state) {
              window.state.activeStudentId = r.student_id;
              window.state.selectedDate = r.log_date;
              window.state.studentTab = "daily";
              window.state.ownerView = "student";
            }
            if (typeof window.loadStudentDetail === "function") {
              window.loadStudentDetail(r.student_id, false);
            } else if (typeof window.render === "function") {
              window.render();
            }
          };
          const delBtn = document.createElement("button");
          delBtn.type = "button";
          delBtn.className = "inbox-item-del";
          delBtn.setAttribute("aria-label", "알림 지우기");
          delBtn.textContent = "×";
          delBtn.onclick = (e) => {
            e.stopPropagation();
            const d = getDismissedIds();
            d.add(r.key);
            saveDismissedIds(d);
            wrapRow.remove();
            if (body.children.length === 0) loadOwnerInbox(true);
          };
          wrapRow.appendChild(row);
          wrapRow.appendChild(delBtn);
          body.appendChild(wrapRow);
        });
        inboxPopover.appendChild(body);
        if (newestId > 0) {
          try { localStorage.setItem(INBOX_SEEN_KEY, String(newestId)); } catch (_) {}
          if (dot) dot.classList.add("hidden");
        }
      } catch (_) {}
    }

    inboxBtn.onclick = async (e) => {
      e.stopPropagation();
      popover.classList.add("hidden");
      const willOpen = inboxPopover.classList.contains("hidden");
      inboxPopover.classList.toggle("hidden", !willOpen);
      if (willOpen) {
        inboxPopover.innerHTML = '<div class="inbox-empty">불러오는 중...</div>';
        await loadOwnerInbox(true);
      }
    };
    swatchBtn.onclick = (e) => {
      e.stopPropagation();
      inboxPopover.classList.add("hidden");
      popover.classList.toggle("hidden");
    };
    document.addEventListener("click", () => {
      popover.classList.add("hidden");
      inboxPopover.classList.add("hidden");
    });
    document.body.appendChild(popover);
    document.body.appendChild(inboxPopover);

    applyAccent(savedAccent);
    applyFontSize(savedFont);
    applyShape(savedShape);

    bar.appendChild(inboxBtn);
    bar.appendChild(swatchBtn);

    // Check unread badge silently on load & every 60s
    setTimeout(() => loadOwnerInbox(false), 1200);
    setInterval(() => loadOwnerInbox(false), 60000);

    const appEl = document.getElementById("app");
    if (appEl && appEl.parentNode) {
      appEl.parentNode.insertBefore(bar, appEl);
      bar.style.maxWidth = "960px";
      bar.style.margin = "0 auto";
      bar.style.padding = "max(12px, env(safe-area-inset-top)) 18px 0";
      bar.style.background = "#FFFFFF";
    } else {
      document.body.appendChild(bar);
    }
  }

  window.__onlineStudentIds = window.__onlineStudentIds || new Set();
  let presenceChannel = null;
  let trackedStudentId = null;

  function applyPresenceDots() {
    const onlineSet = window.__onlineStudentIds || new Set();
    document.querySelectorAll("[data-presence-dot]").forEach((dot) => {
      const sid = Number(dot.getAttribute("data-presence-dot"));
      const on = onlineSet.has(sid);
      dot.style.background = on ? "#22C55E" : "#D1D5DB";
      dot.style.boxShadow = on
        ? "0 0 0 3px rgba(34,197,94,0.25), 0 0 10px rgba(34,197,94,0.85)"
        : "none";
      dot.title = on ? "앱 사용 중" : "오프라인";
    });
  }

  function startPresence(role, studentId) {
    try {
      if (!sb.channel) return;
      if (presenceChannel && (role !== "member" || trackedStudentId === studentId)) {
        applyPresenceDots();
        return;
      }
      if (presenceChannel) {
        try { sb.removeChannel(presenceChannel); } catch (_) {}
        presenceChannel = null;
      }
      trackedStudentId = role === "member" ? Number(studentId || 0) : null;
      const ch = sb.channel("gwaoe-online-v1", {
        config: { presence: { key: role === "member" && trackedStudentId ? `s_${trackedStudentId}` : `o_${Math.random().toString(36).slice(2, 8)}` } },
      });
      ch.on("presence", { event: "sync" }, () => {
        const next = new Set();
        const state = ch.presenceState() || {};
        Object.values(state).forEach((entries) => {
          (entries || []).forEach((meta) => {
            if (meta && meta.role === "member" && meta.student_id) {
              next.add(Number(meta.student_id));
            }
          });
        });
        window.__onlineStudentIds = next;
        applyPresenceDots();
      });
      ch.subscribe(async (status) => {
        if (status === "SUBSCRIBED" && role === "member" && trackedStudentId) {
          try {
            await ch.track({ role: "member", student_id: trackedStudentId, ts: Date.now() });
          } catch (_) {}
        }
      });
      presenceChannel = ch;
    } catch (_) {}
  }

  document.addEventListener("visibilitychange", () => {
    if (!presenceChannel || !trackedStudentId) return;
    if (document.visibilityState === "hidden") {
      try { presenceChannel.untrack(); } catch (_) {}
    } else if (document.visibilityState === "visible") {
      try { presenceChannel.track({ role: "member", student_id: trackedStudentId, ts: Date.now() }); } catch (_) {}
    }
  });
  window.addEventListener("pagehide", () => {
    if (presenceChannel && trackedStudentId) {
      try { presenceChannel.untrack(); } catch (_) {}
    }
  });

  function onAuthenticated(session) {
    if (!session || !session.user) return;
    const overlay = document.getElementById("sb-auth-overlay");
    if (overlay) overlay.remove();
    mountLogoutChip();
    if ((window.location.hash || "").includes("access_token=")) {
      try { history.replaceState(null, "", window.location.pathname + window.location.search); } catch (_) {}
    }
    if (typeof window.loadMe === "function") {
      try {
        const hasCachedScreen = Boolean(window.state && window.state.role);
        window.loadMe(hasCachedScreen || Boolean(document.querySelector(".app-shell")));
      } catch (_) {}
    }
  }

  sb.auth.onAuthStateChange((event, session) => {
    if ((event === "SIGNED_IN" || event === "INITIAL_SESSION" || event === "TOKEN_REFRESHED") && session && session.user) {
      onAuthenticated(session);
    }
  });

  window.addEventListener("DOMContentLoaded", async () => {
    const hash = window.location.hash || "";
    const search = window.location.search || "";
    const hashParams = new URLSearchParams(hash.replace(/^#/, ""));
    const searchParams = new URLSearchParams(search);

    if (searchParams.get("logout") === "1") {
      try { await sb.auth.signOut(); } catch (_) {}
      try { localStorage.removeItem(ME_CACHE_KEY); } catch (_) {}
      sessionStorage.clear();
      try { history.replaceState(null, "", window.location.pathname); } catch (_) {}
      mountAuthOverlay();
      return;
    }

    // 1) If Supabase returned an OAuth error in URL, show it visibly instead of failing silently
    const oauthErr = hashParams.get("error_description") || searchParams.get("error_description") || hashParams.get("error") || searchParams.get("error");
    if (oauthErr) {
      mountAuthOverlay();
      const msgEl = document.getElementById("sb-msg");
      if (msgEl) { msgEl.style.color = "#DC2626"; msgEl.textContent = "로그인 오류: " + decodeURIComponent(oauthErr.replace(/\+/g, " ")); }
      return;
    }

    // 2) Explicitly hydrate session from implicit hash tokens if present
    const hAccess = hashParams.get("access_token");
    const hRefresh = hashParams.get("refresh_token");
    if (hAccess && hRefresh) {
      try {
        const { data: setRes, error: setErr } = await sb.auth.setSession({ access_token: hAccess, refresh_token: hRefresh });
        if (!setErr && setRes && setRes.session) {
          onAuthenticated(setRes.session);
          return;
        }
      } catch (_) {}
    }

    // 3) Explicitly check existing session (and wait briefly on PKCE ?code= return)
    const hasOAuthReturn = Boolean(hAccess) || searchParams.has("code");
    const { data: sData } = await sb.auth.getSession();
    let session = (sData && sData.session) || null;
    if (!session && hasOAuthReturn) {
      await new Promise((r) => setTimeout(r, 1200));
      const { data: sData2 } = await sb.auth.getSession();
      session = (sData2 && sData2.session) || null;
    }
    if (!session || !session.user) mountAuthOverlay();
    else onAuthenticated(session);
  });

  // Expose manual student remind helper for owner UI
  window.sendStudentRemind = async function ({ student_id, log_date, message }) {
    const res = await origFetch(`${SUPABASE_URL}/functions/v1/send-homework-reminders`, {
      method: "POST",
      headers: { "Content-Type": "application/json", apikey: SUPABASE_KEY },
      body: JSON.stringify({
        mode: "student_remind",
        student_id,
        log_date,
        message,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || "알림 전송에 실패했어요.");
    return data;
  };
})();
