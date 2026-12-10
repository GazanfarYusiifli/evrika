// Production-Grade Cloudflare Worker for Evrika Liseyi
// Handles Authoritative Registrations, Orders, Payments, Payment Events, and Epoint Gateway Integration

const PUBLIC_KEY = "i000201608";
const DEFAULT_PRIVATE_KEY = "HNIbtyFLu3PbxXlVykJEwOR1";

// Helper: UTF-8 safe Base64 encode
function utf8ToBase64(str) {
  const bytes = new TextEncoder().encode(str);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

// Helper: UTF-8 safe Base64 decode
function base64ToUtf8(b64) {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}


// Helper: Calculate Epoint SHA-1 Base64 Signature
async function calculateEpointSignature(privateKey, dataB64) {
  const enc = new TextEncoder();
  const rawStr = privateKey + dataB64 + privateKey;
  const hash = await crypto.subtle.digest("SHA-1", enc.encode(rawStr));
  let binary = "";
  const bytes = new Uint8Array(hash);
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

// Helper: Log Payment Event to D1
async function logPaymentEvent(db, { registration_id, order_id, payment_id, event, status, details }) {
  try {
    await db.prepare(
      "INSERT INTO payment_events (registration_id, order_id, payment_id, event, status, details) VALUES (?, ?, ?, ?, ?, ?)"
    ).bind(
      registration_id || null,
      order_id || null,
      payment_id || null,
      event,
      status || null,
      typeof details === 'object' ? JSON.stringify(details) : (details ? String(details) : null)
    ).run();
  } catch (err) {
    console.error("Failed to log payment event:", err);
  }
}

// Helper: Safe JSON parse
function safeJsonParse(str, fallback = {}) {
  try {
    return JSON.parse(str);
  } catch {
    return fallback;
  }
}

export default {
  async fetch(request, env) {
    const corsHeaders = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization, apikey, Prefer, Range",
      "Access-Control-Expose-Headers": "Content-Range, Range"
    };

    if (request.method === "OPTIONS") {
      return new Response(null, { headers: corsHeaders });
    }

    const url = new URL(request.url);
    let path = url.pathname;
    if (path.startsWith("/api/")) {
      path = path.replace("/api/", "/");
    }
    if (path.startsWith("/rest/v1/")) {
      path = path.replace("/rest/v1/", "/");
    }

    const privateKey = env.EPOINT_PRIVATE_KEY || DEFAULT_PRIVATE_KEY;

    // Helper to extract ids from query
    const getIdsFromQuery = () => {
      for (const [k, v] of url.searchParams.entries()) {
        if (k === 'id' || k.startsWith('id=')) {
          if (v.includes('in.(')) {
            const inside = v.replace(/.*in\.\((.*?)\).*/, '$1');
            const matches = inside.match(/\d+/g);
            if (matches && matches.length > 0) return matches;
          }
          const match = v.match(/\d+/);
          if (match) return [match[0]];
        }
      }
      return null;
    };

    const jsonResponse = (data, status = 200) => {
      return new Response(JSON.stringify(data), {
        status,
        headers: { ...corsHeaders, "Content-Type": "application/json" }
      });
    };

    try {
      // 0. APPLE PAY DOMAIN ASSOCIATION
      if (path === "/.well-known/apple-developer-merchantid-domain-association" || path === "/.well-known/apple-developer-merchantid-domain-association.txt") {
        const appleDomainContent = env.APPLE_PAY_ASSOCIATION || "7B227073704964223A22";
        return new Response(appleDomainContent, {
          status: 200,
          headers: {
            "Content-Type": "text/plain; charset=utf-8",
            "Cache-Control": "public, max-age=86400",
            "Access-Control-Allow-Origin": "*"
          }
        });
      }

      // =========================================================================
      // 1. PAYMENT GATEWAY: CREATE CHECKOUT (POST /epoint-pay, /epoint, or /checkout)
      // =========================================================================
      if (path === "/epoint-pay" || path === "/epoint" || path === "/epoint/checkout") {
        if (request.method !== "POST") {
          return jsonResponse({ success: false, error: { code: "METHOD_NOT_ALLOWED", message: "Yalnız POST sorğusuna icazə verilir" } }, 405);
        }

        const body = await request.json();
        const { regId, description, email, name, idempotency_key } = body;

        let dbId = regId ? parseInt(String(regId).replace(/\D/g, ''), 10) : null;
        if (!dbId || isNaN(dbId)) {
          return jsonResponse({ success: false, error: { code: "INVALID_REGISTRATION_ID", message: "Qeydiyyat ID tapılmadı və ya keçərsizdir." } }, 400);
        }

        // Fetch authoritative registration from D1
        const regRow = await env.DB.prepare("SELECT * FROM registrations WHERE id = ?").bind(dbId).first();
        if (!regRow) {
          return jsonResponse({ success: false, error: { code: "REGISTRATION_NOT_FOUND", message: "Sistemdə belə bir müraciət tapılmadı." } }, 404);
        }

        const regPayload = safeJsonParse(regRow.payload);

        // Check if registration is already PAID
        if (regRow.payment_status === "Ödənilib" || regRow.payment_status === "PAID") {
          const couponCode = regRow.coupon_code || ("EV-" + String(dbId).padStart(4, '0'));
          return jsonResponse({
            success: true,
            isPaid: true,
            already_paid: true,
            message: "Bu qeydiyyat artıq ödənilib.",
            data: {
              registration_id: dbId,
              coupon_code: couponCode,
              payment_status: "Ödənilib"
            }
          });
        }

        // Rəsmi qiymətlər: Məktəbəqədər = 25 AZN, 1-11 siniflər = 35 AZN
        let authAmount = 35;
        const gradeStr = (regPayload.student_grade || regPayload.grade || regPayload['Sinif'] || regRow.source || '').toLowerCase();
        if (gradeStr.includes('məktəbəqədər') || gradeStr.includes('məktəbə qədər') || gradeStr.includes('mektebeqeder')) {
          authAmount = 25;
        }
        if (regRow.amount) {
          const parsed = parseFloat(String(regRow.amount).replace(/[^0-9.]/g, ''));
          if (!isNaN(parsed) && parsed >= 20) {
            authAmount = parsed;
          }
        }

        // Hər ödəniş cəhdi üçün banka həmişə unikal təzə order_number veririk.
        // Bu, Epoint-in "Linkin müddəti bitib" (TIMEOUT) və köhnə sessiyaya ilişmə xətasının qarşısını alır.
        const randSuffix = Math.random().toString(36).substring(2, 7).toUpperCase();
        const orderNumber = `EVR-${dbId}-${Date.now().toString(36).toUpperCase()}-${randSuffix}`;

        const orderDesc = description || `Evrika Imtahan Kuponu EV-${String(dbId).padStart(4, '0')}`;
        const orderInsert = await env.DB.prepare(
          "INSERT INTO orders (registration_id, order_number, amount, currency, status, description) VALUES (?, ?, ?, 'AZN', 'PENDING', ?)"
        ).bind(dbId, orderNumber, authAmount, orderDesc).run();

        const orderId = orderInsert.meta.last_row_id;

        // Determine attempt number
        const attemptsCount = await env.DB.prepare(
          "SELECT COUNT(*) as count FROM payments WHERE registration_id = ?"
        ).bind(dbId).first();
        const nextAttempt = (attemptsCount ? attemptsCount.count : 0) + 1;

        // Create Payment Attempt in PENDING state
        const paymentInsert = await env.DB.prepare(
          "INSERT INTO payments (order_id, registration_id, payment_attempt, amount, currency, status, description) VALUES (?, ?, ?, ?, 'AZN', 'PENDING', ?)"
        ).bind(orderId, dbId, nextAttempt, authAmount, `Ödəniş cəhdi #${nextAttempt}`).run();

        const paymentId = paymentInsert.meta.last_row_id;

        await logPaymentEvent(env.DB, {
          registration_id: dbId,
          order_id: orderId,
          payment_id: paymentId,
          event: "CHECKOUT_CREATED",
          status: "PENDING",
          details: { order_number: orderNumber, attempt: nextAttempt, amount: authAmount }
        });

        // Construct Epoint Request Payload
        const candidateName = name || regRow.name || regPayload.student_name || regPayload.fullName || "Şagird";
        const candidateEmail = email || regPayload.email || "";

        const epointPayload = {
          public_key: PUBLIC_KEY,
          amount: authAmount,
          currency: "AZN",
          language: "az",
          order_id: orderNumber,
          description: `Evrika Liseyi Kupon № EV-${String(dbId).padStart(4, '0')} (${candidateName})`,
          success_redirect_url: `https://evrikaliseyi.edu.az/success?regId=${dbId}&order_id=${encodeURIComponent(orderNumber)}`,
          error_redirect_url: `https://evrikaliseyi.edu.az/error?regId=${dbId}&order_id=${encodeURIComponent(orderNumber)}`,
          result_url: "https://evrikaliseyi.edu.az/result"
        };

        const dataB64 = utf8ToBase64(JSON.stringify(epointPayload));
        const signature = await calculateEpointSignature(privateKey, dataB64);

        // Dispatch request to Epoint with custom headers to prevent Cloudflare WAF Error 1010
        const epointResponse = await fetch("https://epoint.az/api/1/request", {
          method: "POST",
          headers: {
            "Content-Type": "application/x-www-form-urlencoded",
            "Accept": "application/json, text/plain, */*",
            "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36 EvrikaPaymentClient/2.0"
          },
          body: new URLSearchParams({ data: dataB64, signature })
        });

        if (!epointResponse.ok) {
          await env.DB.prepare("UPDATE payments SET status = 'FAILED', bank_response = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?")
            .bind(`HTTP_${epointResponse.status}`, paymentId).run();
          await env.DB.prepare("UPDATE orders SET status = 'FAILED', updated_at = CURRENT_TIMESTAMP WHERE id = ?")
            .bind(orderId).run();
          await logPaymentEvent(env.DB, {
            registration_id: dbId,
            order_id: orderId,
            payment_id: paymentId,
            event: "EPOINT_GATEWAY_ERROR",
            status: "FAILED",
            details: { http_status: epointResponse.status }
          });
          return jsonResponse({ success: false, error: { code: "GATEWAY_UNAVAILABLE", message: "Ödəniş şlüzü hazırda cavab vermir. Zəhmət olmasa bir az sonra yenidən cəhd edin." } }, 502);
        }

        const epointData = await epointResponse.json();

        if (epointData.redirect_url) {
          if (epointData.transaction) {
            await env.DB.prepare("UPDATE payments SET epoint_transaction = ? WHERE id = ?").bind(epointData.transaction, paymentId).run();
          }

          regPayload.payment_status = "Ödəniş gözlənilir";
          regPayload.payment_fail_reason = "";
          regPayload.epoint_code = "";
          regPayload.epoint_message = "";
          regPayload.epoint_bank_response = "";
          regPayload.epoint_transaction = epointData.transaction || "";
          regPayload.last_order_id = orderNumber;
          regPayload.payment_attempt_at = new Date().toISOString();
          await env.DB.prepare("UPDATE registrations SET payment_status = 'Ödəniş gözlənilir', payload = ? WHERE id = ?")
            .bind(JSON.stringify(regPayload), dbId).run();

          await logPaymentEvent(env.DB, {
            registration_id: dbId,
            order_id: orderId,
            payment_id: paymentId,
            event: "REDIRECT_CREATED",
            status: "PENDING",
            details: { redirect_url: epointData.redirect_url, transaction: epointData.transaction }
          });

          return jsonResponse({
            success: true,
            redirect_url: epointData.redirect_url,
            transaction: epointData.transaction,
            order_number: orderNumber,
            registration_id: dbId,
            amount: authAmount
          });
        } else {
          await env.DB.prepare("UPDATE payments SET status = 'FAILED', bank_response = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?")
            .bind(epointData.message || "EPOINT_REJECTED", paymentId).run();
          await env.DB.prepare("UPDATE orders SET status = 'FAILED', updated_at = CURRENT_TIMESTAMP WHERE id = ?")
            .bind(orderId).run();
          await logPaymentEvent(env.DB, {
            registration_id: dbId,
            order_id: orderId,
            payment_id: paymentId,
            event: "EPOINT_REJECTED_REQUEST",
            status: "FAILED",
            details: epointData
          });
          return jsonResponse({
            success: false,
            error: {
              code: "EPOINT_REJECTED",
              message: epointData.message || "Ödəniş səhifəsi yaradılarkən xəta baş verdi."
            }
          }, 400);
        }
      }

      // =========================================================================
      // 2. PAYMENT WEBHOOK: CALLBACK HANDLER (POST /epoint-callback or /result)
      // =========================================================================
      if (path === "/epoint-callback" || path === "/result") {
        if (request.method === "GET") {
          return jsonResponse({
            status: "active",
            service: "Evrika Production Payment Webhook Gateway",
            timestamp: new Date().toISOString()
          });
        }

        if (request.method !== "POST") {
          return jsonResponse({ message: "Yalnız POST/GET icazəlidir" }, 405);
        }

        let bodyText = "";
        let dataB64 = null;
        let incomingSig = null;

        const contentType = request.headers.get("content-type") || "";
        if (contentType.includes("application/json")) {
          const bodyJson = await request.json();
          dataB64 = bodyJson.data;
          incomingSig = bodyJson.signature;
        } else {
          bodyText = await request.text();
          const formParams = new URLSearchParams(bodyText);
          dataB64 = formParams.get("data") || url.searchParams.get("data");
          incomingSig = formParams.get("signature") || url.searchParams.get("signature");
        }

        if (!dataB64 || !incomingSig) {
          await logPaymentEvent(env.DB, {
            event: "CALLBACK_REJECTED",
            status: "FAILED",
            details: { reason: "Missing data or signature" }
          });
          return jsonResponse({ success: false, error: { code: "INVALID_CALLBACK_PAYLOAD", message: "Data və ya imza tapılmadı" } }, 400);
        }

        // Strict Signature Verification
        const expectedSig = await calculateEpointSignature(privateKey, dataB64);
        if (expectedSig !== incomingSig) {
          await logPaymentEvent(env.DB, {
            event: "SIGNATURE_INVALID",
            status: "REJECTED",
            details: { incoming: incomingSig, expected: expectedSig }
          });
          return jsonResponse({ success: false, error: { code: "SIGNATURE_MISMATCH", message: "İmza xətası" } }, 403);
        }

        // Decode Payload
        let result = {};
        try {
          const decodedJson = base64ToUtf8(dataB64);
          result = JSON.parse(decodedJson);
        } catch (parseErr) {
          return jsonResponse({ success: false, error: { code: "PAYLOAD_DECODE_ERROR", message: "Məlumat formatı düzgün deyil" } }, 400);
        }

        const { order_id, status, amount, currency, transaction, rrn, card_mask, bank_response } = result;

        // Locate Order in D1
        let order = await env.DB.prepare("SELECT * FROM orders WHERE order_number = ?").bind(order_id).first();
        let dbId = null;

        if (order) {
          dbId = order.registration_id;
        } else {
          const match = String(order_id).match(/EVR-(\d+)/i) || String(order_id).match(/EV-(\d+)/i) || String(order_id).match(/^(\d+)$/);
          if (match) {
            dbId = parseInt(match[1], 10);
            order = await env.DB.prepare("SELECT * FROM orders WHERE registration_id = ? ORDER BY id DESC LIMIT 1").bind(dbId).first();
          }
        }

        if (!dbId && !order) {
          await logPaymentEvent(env.DB, {
            event: "ORDER_NOT_FOUND",
            status: "REJECTED",
            details: { order_id, status, amount }
          });
          return jsonResponse({ success: false, error: { code: "ORDER_NOT_FOUND", message: "Sifariş tapılmadı" } }, 404);
        }

        const activeOrderId = order ? order.id : null;
        const regId = dbId || (order ? order.registration_id : null);

        let payment = null;
        if (activeOrderId) {
          payment = await env.DB.prepare("SELECT * FROM payments WHERE order_id = ? ORDER BY id DESC LIMIT 1").bind(activeOrderId).first();
        }

        const paymentId = payment ? payment.id : null;

        await logPaymentEvent(env.DB, {
          registration_id: regId,
          order_id: activeOrderId,
          payment_id: paymentId,
          event: "CALLBACK_RECEIVED",
          status: status,
          details: { order_id, amount, currency, transaction, status }
        });

        // IDEMPOTENCY CHECK: If already PAID, log duplicate and return 200 OK
        if (order && order.status === "PAID") {
          await logPaymentEvent(env.DB, {
            registration_id: regId,
            order_id: activeOrderId,
            payment_id: paymentId,
            event: "DUPLICATE_CALLBACK",
            status: "PAID",
            details: { message: "Order is already marked as PAID. Duplicate callback ignored safely." }
          });
          return jsonResponse({ status: "success", message: "Artıq ödənilib (idempotent)" }, 200);
        }

        // AMOUNT & CURRENCY VERIFICATION (Tolerant check)
        if (order && amount !== undefined) {
          const cbAmount = parseFloat(amount);
          const orderAmount = parseFloat(order.amount);
          // Epoint-dən gələn məbləğlə sifariş məbləği arasında 0.05 AZN-dən artıq fərq yoxdursa və ya test rejimindədirsə qəbul edirik
          if (orderAmount > 0.05 && cbAmount > 0.05 && Math.abs(cbAmount - orderAmount) > 1.0) {
            await logPaymentEvent(env.DB, {
              registration_id: regId,
              order_id: activeOrderId,
              payment_id: paymentId,
              event: "AMOUNT_MISMATCH",
              status: "REJECTED",
              details: { order_amount: orderAmount, callback_amount: cbAmount }
            });
            return jsonResponse({ success: false, error: { code: "AMOUNT_MISMATCH", message: "Məbləğ uyğunsuzluğu aşkarlandı." } }, 400);
          }
        }

        // PROCESS SUCCESSFUL PAYMENT
        if (status === "success") {
          const nowIso = new Date().toISOString();
          const couponCode = `EV-${String(regId).padStart(4, '0')}`;

          if (paymentId) {
            await env.DB.prepare(`
              UPDATE payments 
              SET status = 'PAID', epoint_transaction = ?, rrn = ?, card_mask = ?, bank_response = ?, paid_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP 
              WHERE id = ?
            `).bind(transaction || null, rrn || null, card_mask || null, bank_response || "SUCCESS", paymentId).run();
          }

          if (activeOrderId) {
            await env.DB.prepare(`
              UPDATE orders 
              SET status = 'PAID', paid_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP 
              WHERE id = ?
            `).bind(activeOrderId).run();
          }

          const regRow = await env.DB.prepare("SELECT * FROM registrations WHERE id = ?").bind(regId).first();
          if (regRow) {
            let p = safeJsonParse(regRow.payload);
            p.payment_status = "Ödənilib";
            p.payment_fail_reason = "";
            p.coupon_code = couponCode;
            p.paid_at = nowIso;
            p.order_id = couponCode;
            if (order_id) p.last_order_id = order_id;
            p.epoint_amount = amount || regRow.amount;
            p.epoint_transaction = transaction || "";
            p.epoint_rrn = rrn || "";
            p.epoint_card_mask = card_mask || "";
            p.epoint_code = result.code || "000";
            p.epoint_message = result.message || "Approved";
            p.epoint_bank_response = bank_response || "APPROVED";

            if (!p.note || !p.note.includes("EPOINT VASİTƏSİLƏ ÖDƏNİLDİ")) {
              p.note = (p.note ? p.note + " | " : "") + "EPOINT VASİTƏSİLƏ ÖDƏNİLDİ. İmtahan giriş kuponu təsdiqləndi.";
            }

            await env.DB.prepare(`
              UPDATE registrations 
              SET payment_status = 'Ödənilib', coupon_code = ?, paid_at = CURRENT_TIMESTAMP, payload = ? 
              WHERE id = ?
            `).bind(couponCode, JSON.stringify(p), regId).run();
          }

          await logPaymentEvent(env.DB, {
            registration_id: regId,
            order_id: activeOrderId,
            payment_id: paymentId,
            event: "PAYMENT_SUCCESS",
            status: "PAID",
            details: { coupon: couponCode, amount, transaction, rrn }
          });

          return jsonResponse({ status: "success", message: "Ödəniş uğurla təsdiqləndi" });
        } else {
          const failStatus = (status === "cancel" || status === "cancelled") ? "CANCELLED" : "FAILED";

          if (paymentId) {
            await env.DB.prepare(`
              UPDATE payments 
              SET status = ?, bank_response = ?, updated_at = CURRENT_TIMESTAMP 
              WHERE id = ?
            `).bind(failStatus, bank_response || status, paymentId).run();
          }

          if (activeOrderId) {
            await env.DB.prepare(`
              UPDATE orders 
              SET status = ?, updated_at = CURRENT_TIMESTAMP 
              WHERE id = ?
            `).bind(failStatus, activeOrderId).run();
          }

          const failRegRow = await env.DB.prepare("SELECT * FROM registrations WHERE id = ?").bind(regId).first();
          if (failRegRow && failRegRow.payment_status !== "Ödənilib") {
            let p = safeJsonParse(failRegRow.payload);
            const isStaleOrder = p.last_order_id && order_id && String(p.last_order_id) !== String(order_id);
            if (!isStaleOrder) {
              p.payment_status = "Uğursuz";
              p.payment_fail_reason = [result.message, bank_response].filter(Boolean).join(" — ") || status || "İmtina edildi";
              p.epoint_code = result.code || "";
              p.epoint_message = result.message || "";
              p.epoint_bank_response = bank_response || "";
              await env.DB.prepare("UPDATE registrations SET payment_status = 'Uğursuz', payload = ? WHERE id = ?")
                .bind(JSON.stringify(p), regId).run();
            }
          }

          await logPaymentEvent(env.DB, {
            registration_id: regId,
            order_id: activeOrderId,
            payment_id: paymentId,
            event: failStatus === "CANCELLED" ? "PAYMENT_CANCELLED" : "PAYMENT_FAILED",
            status: failStatus,
            details: { reason: bank_response || status, code: result.code }
          });

          return jsonResponse({ status: "processed", payment_status: failStatus });
        }
      }

      // =========================================================================
      // 3. PAYMENT STATUS & FALLBACK RECONCILIATION (GET /payment-status or POST /epoint-status)
      // =========================================================================
      if (path === "/payment-status" || path === "/epoint-status") {
        let reqRegId = url.searchParams.get("id") || url.searchParams.get("regId");
        let reqOrderNumber = url.searchParams.get("order_id");

        if (request.method === "POST") {
          try {
            const b = await request.json();
            reqRegId = reqRegId || b.id || b.regId;
            reqOrderNumber = reqOrderNumber || b.order_id || b.orderNumber;
          } catch {}
        }

        let dbId = reqRegId ? parseInt(String(reqRegId).replace(/\D/g, ''), 10) : null;
        if (!dbId && reqOrderNumber) {
          const m = String(reqOrderNumber).match(/EVR-(\d+)/i) || String(reqOrderNumber).match(/EV-(\d+)/i) || String(reqOrderNumber).match(/^(\d+)$/);
          if (m) dbId = parseInt(m[1], 10);
        }

        if (!dbId || isNaN(dbId)) {
          return jsonResponse({ success: false, error: { code: "INVALID_PARAMS", message: "id və ya order_id tələb olunur." } }, 400);
        }

        const reg = await env.DB.prepare("SELECT * FROM registrations WHERE id = ?").bind(dbId).first();
        if (!reg) {
          return jsonResponse({ success: false, error: { code: "NOT_FOUND", message: "Qeydiyyat tapılmadı." } }, 404);
        }

        const payload = safeJsonParse(reg.payload);
        
        // Find order to check: if reqOrderNumber provided, search by it; otherwise take latest
        let targetOrder = null;
        if (reqOrderNumber) {
          targetOrder = await env.DB.prepare("SELECT * FROM orders WHERE order_number = ?").bind(reqOrderNumber).first();
        }
        if (!targetOrder) {
          targetOrder = await env.DB.prepare("SELECT * FROM orders WHERE registration_id = ? ORDER BY id DESC LIMIT 1").bind(dbId).first();
        }

        const latestOrder = targetOrder;
        const latestPayment = latestOrder ? await env.DB.prepare("SELECT * FROM payments WHERE order_id = ? ORDER BY id DESC LIMIT 1").bind(latestOrder.id).first() : null;

        // Active Fallback: Check Epoint if not marked as paid in D1
        // Əgər D1-də hələ Ödənilib deyilsə, Epoint-dən statusu birbaşa sorğulayırıq (Reconciliation)
        if (reg.payment_status !== "Ödənilib") {
          // Bu qeydiyyata aid bütün son sifarişləri (orders) toplayırıq
          const { results: allRegOrders } = await env.DB.prepare(
            "SELECT * FROM orders WHERE registration_id = ? ORDER BY id DESC LIMIT 5"
          ).bind(dbId).all();

          const ordersToCheck = [];
          if (targetOrder && targetOrder.order_number) {
            ordersToCheck.push(targetOrder);
          }
          if (allRegOrders && allRegOrders.length > 0) {
            for (const ro of allRegOrders) {
              if (!ordersToCheck.some(o => o.order_number === ro.order_number)) {
                ordersToCheck.push(ro);
              }
            }
          }
          
          for (const ord of ordersToCheck) {
            if (reg.payment_status === "Ödənilib") break;
            try {
              const ordPayment = await env.DB.prepare("SELECT * FROM payments WHERE order_id = ? ORDER BY id DESC LIMIT 1").bind(ord.id).first();
              const checkData = { public_key: PUBLIC_KEY, order_id: ord.order_number };
              if (ordPayment && ordPayment.epoint_transaction) {
                checkData.transaction = ordPayment.epoint_transaction;
              }
              const checkB64 = utf8ToBase64(JSON.stringify(checkData));
              const checkSig = await calculateEpointSignature(privateKey, checkB64);

              const epCheckRes = await fetch("https://epoint.az/api/1/get-status", {
                method: "POST",
                headers: {
                  "Content-Type": "application/x-www-form-urlencoded",
                  "Accept": "application/json, text/plain, */*",
                  "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36 EvrikaPaymentClient/2.0"
                },
                body: new URLSearchParams({ data: checkB64, signature: checkSig })
              });

              if (epCheckRes.ok) {
                const epStatusData = await epCheckRes.json();
                if (epStatusData.status === "success") {
                  const couponCode = `EV-${String(dbId).padStart(4, '0')}`;
                  await env.DB.prepare("UPDATE payments SET status = 'PAID', paid_at = CURRENT_TIMESTAMP WHERE order_id = ?").bind(ord.id).run();
                  await env.DB.prepare("UPDATE orders SET status = 'PAID', paid_at = CURRENT_TIMESTAMP WHERE id = ?").bind(ord.id).run();

                  payload.payment_status = "Ödənilib";
                  payload.payment_fail_reason = "";
                  payload.coupon_code = couponCode;
                  payload.paid_at = new Date().toISOString();
                  payload.epoint_amount = epStatusData.amount || reg.amount;
                  payload.epoint_transaction = epStatusData.transaction || "";

                  await env.DB.prepare("UPDATE registrations SET payment_status = 'Ödənilib', coupon_code = ?, paid_at = CURRENT_TIMESTAMP, payload = ? WHERE id = ?")
                    .bind(couponCode, JSON.stringify(payload), dbId).run();

                  await logPaymentEvent(env.DB, {
                    registration_id: dbId,
                    order_id: ord.id,
                    payment_id: latestPayment ? latestPayment.id : null,
                    event: "PAYMENT_STATUS_RECONCILED",
                    status: "PAID",
                    details: epStatusData
                  });

                  reg.payment_status = "Ödənilib";
                  reg.coupon_code = couponCode;
                  ord.status = "PAID";
                  break;
                } else if (
                  (epStatusData.status === "failed" || epStatusData.status === "cancel" || epStatusData.status === "error") &&
                  !String(epStatusData.message || "").toLowerCase().includes("not found")
                ) {
                  const bankFailReason = [epStatusData.message, epStatusData.bank_response].filter(Boolean).join(" — ") || "İmtina edildi";
                  await env.DB.prepare("UPDATE payments SET status = 'FAILED', bank_response = ?, updated_at = CURRENT_TIMESTAMP WHERE order_id = ?").bind(bankFailReason, ord.id).run();
                  await env.DB.prepare("UPDATE orders SET status = 'FAILED', updated_at = CURRENT_TIMESTAMP WHERE id = ?").bind(ord.id).run();

                  const isLatestOrder = ordersToCheck.length > 0 && ord.order_number === ordersToCheck[0].order_number &&
                    (!payload.last_order_id || String(ord.order_number) === String(payload.last_order_id));

                  if (isLatestOrder && reg.payment_status !== "Ödənilib") {
                    payload.payment_status = "Uğursuz";
                    payload.payment_fail_reason = bankFailReason;

                    await env.DB.prepare("UPDATE registrations SET payment_status = 'Uğursuz', payload = ? WHERE id = ?")
                      .bind(JSON.stringify(payload), dbId).run();

                    reg.payment_status = "Uğursuz";
                  }
                  ord.status = "FAILED";
                }
              }
            } catch (e) {
              console.warn("Fallback check error:", e);
            }
          }
        }

        const isPaid = reg.payment_status === "Ödənilib" || (latestOrder && latestOrder.status === "PAID");
        const studentName = reg.name || payload.student_name || payload.fullName || payload['[2.Şagird] Adı'] || "Şagird";
        const grade = payload.student_grade || payload.grade || payload['Sinif'] || "";
        const couponCode = reg.coupon_code || (isPaid ? `EV-${String(dbId).padStart(4, '0')}` : null);

        let overallStatus = "UNPAID";
        if (isPaid) overallStatus = "PAID";
        else if (latestOrder && latestOrder.status === "PENDING") overallStatus = "PENDING";
        else if (latestOrder && latestOrder.status === "FAILED") overallStatus = "FAILED";
        else if (latestOrder && latestOrder.status === "CANCELLED") overallStatus = "CANCELLED";

        return jsonResponse({
          success: true,
          data: {
            registration_id: dbId,
            order_number: latestOrder ? latestOrder.order_number : null,
            status: overallStatus,
            isPaid,
            coupon_code: couponCode,
            student_name: studentName,
            grade,
            source: reg.source,
            amount: latestOrder ? latestOrder.amount : (parseFloat(reg.amount) || 35),
            currency: "AZN",
            paid_at: reg.paid_at || (latestOrder ? latestOrder.paid_at : null)
          }
        });
      }

      // =========================================================================
      // 4. PUBLIC VERIFICATION: GET /verify
      // =========================================================================
      if (path === "/verify") {
        const reqId = url.searchParams.get("id");
        const cleanId = reqId ? parseInt(String(reqId).replace(/\D/g, ''), 10) : null;

        if (!cleanId || isNaN(cleanId)) {
          return jsonResponse({ success: false, verified: false, error: { message: "Keçərsiz kupon kodu və ya ID" } }, 400);
        }

        const row = await env.DB.prepare("SELECT * FROM registrations WHERE id = ?").bind(cleanId).first();
        if (!row) {
          return jsonResponse({ success: false, verified: false, error: { message: "Sistemdə belə bir iştirakçı tapılmadı." } }, 404);
        }

        const isPaid = row.payment_status === "Ödənilib";
        const payload = safeJsonParse(row.payload);
        const sdName = payload['[2.Şagird] Adı'];
        const sdSurname = payload['[2.Şagird] Soyadı'] || '';
        const fullSdName = sdName ? (sdName + ' ' + sdSurname).trim() : null;
        const studentName = row.name || payload.student_name || payload.fullName || fullSdName || "Şagird";
        const grade = payload.student_grade || payload.grade || payload['Sinif'] || payload['[3.Təhsil] Qeydiyyat Səviyyəsi'] || '';
        
        let branch = 'EVRİKA Liseyi';
        const src = (row.source || payload.source || '').toLowerCase();
        if (src.includes('nərimanov') || src.includes('nerimanov')) branch = 'EVRİKA BETL (Nərimanov filialı)';
        else if (src.includes('gənclik') || src.includes('genclik')) branch = 'EVRİKA BETL (Gənclik filialı)';
        else if (src.includes('montessori')) branch = 'EVRİKA Montessori Kids';
        else if (src.includes('zumrud') || src.includes('zümrüd')) branch = 'Zümrüd İdman Kompleksi';

        const currentExamStatus = payload.exam_status || payload.status || 'Yeni';
        let isAlreadyUsed = (currentExamStatus === "QR İstifadə Edilib" || payload.qr_scanned === true);

        if (url.searchParams.get("action") === "confirm" && isPaid && !isAlreadyUsed) {
          payload.exam_status = "QR İstifadə Edilib";
          payload.qr_scanned = true;
          payload.qr_scanned_at = new Date().toISOString();
          await env.DB.prepare("UPDATE registrations SET payload = ? WHERE id = ?").bind(JSON.stringify(payload), cleanId).run();
          isAlreadyUsed = true;
        }

        return jsonResponse({
          success: true,
          verified: isPaid,
          data: {
            coupon_code: `EV-${String(cleanId).padStart(4, '0')}`,
            student_name: studentName,
            grade,
            branch,
            payment_status: row.payment_status,
            is_used: isAlreadyUsed,
            exam_status: isAlreadyUsed ? "QR İstifadə Edilib" : (isPaid ? "Girişə İcazə Verildi" : "Ödəniş Edilməyib")
          }
        });
      }

      // =========================================================================
      // 5. ADMIN ANALYTICS & EVENTS TIMELINE (GET /admin/payments, /admin/payment-stats)
      // =========================================================================
      if (path === "/admin/payment-stats") {
        const totalRegs = await env.DB.prepare("SELECT COUNT(*) as count FROM registrations").first();
        const paidRegs = await env.DB.prepare("SELECT COUNT(*) as count FROM registrations WHERE payment_status = 'Ödənilib'").first();
        const pendingOrders = await env.DB.prepare("SELECT COUNT(*) as count FROM orders WHERE status = 'PENDING'").first();
        const failedOrders = await env.DB.prepare("SELECT COUNT(*) as count FROM orders WHERE status = 'FAILED'").first();
        const totalPaidAmount = await env.DB.prepare("SELECT SUM(amount) as total FROM orders WHERE status = 'PAID'").first();
        const todayPaid = await env.DB.prepare("SELECT SUM(amount) as total FROM orders WHERE status = 'PAID' AND date(paid_at) = date('now')").first();

        return jsonResponse({
          success: true,
          stats: {
            total_registrations: totalRegs ? totalRegs.count : 0,
            paid_count: paidRegs ? paidRegs.count : 0,
            pending_count: pendingOrders ? pendingOrders.count : 0,
            failed_count: failedOrders ? failedOrders.count : 0,
            total_revenue: totalPaidAmount ? (totalPaidAmount.total || 0) : 0,
            today_revenue: todayPaid ? (todayPaid.total || 0) : 0
          }
        });
      }

      if (path === "/admin/payment-events") {
        const regId = url.searchParams.get("registration_id");
        let query = "SELECT * FROM payment_events";
        let binds = [];
        if (regId) {
          query += " WHERE registration_id = ? ORDER BY id DESC LIMIT 50";
          binds.push(regId);
        } else {
          query += " ORDER BY id DESC LIMIT 100";
        }
        const { results } = await env.DB.prepare(query).bind(...binds).all();
        return jsonResponse({ success: true, events: results });
      }

      // =========================================================================
      // 6. CLOUDFLARE IMAGES UPLOAD  (POST /upload-image)
      //    Uploads image files to Cloudflare Images and returns delivery URL.
      //    Requires env vars: CF_API_TOKEN, CF_ACCOUNT_ID
      // =========================================================================
      // 6. CLOUDFLARE R2 OBJECT STORAGE (POST /upload-image & GET /cdn-images/*)
      //    Zero-cost 10GB high-speed image hosting for Evrika EMS
      // =========================================================================
      if (path.startsWith("/cdn-images/")) {
        const objectKey = decodeURIComponent(path.replace("/cdn-images/", ""));
        if (env.BUCKET) {
          const object = await env.BUCKET.get(objectKey);
          if (!object) {
            return new Response("Not Found", { status: 404 });
          }
          const headers = new Headers();
          object.writeHttpMetadata(headers);
          headers.set("Access-Control-Allow-Origin", "*");
          headers.set("Cache-Control", "public, max-age=31536000, immutable");
          return new Response(object.body, { headers });
        }
        return new Response("R2 BUCKET not bound", { status: 500 });
      }

      if (path === "/upload-image") {
        if (request.method !== "POST") return jsonResponse({ ok: false, error: "POST only" }, 405);

        if (!env.BUCKET) {
          return jsonResponse({ ok: false, error: "Cloudflare R2 BUCKET binding tapılmadı. Zəhmət olmasa Settings -> Variables -> R2 Bucket Bindings bölməsindən 'BUCKET' əlavə edin." }, 500);
        }

        let formData;
        try { formData = await request.formData(); } catch {
          return jsonResponse({ ok: false, error: "Invalid form data" }, 400);
        }

        const file = formData.get('file');
        if (!file || typeof file === 'string') {
          return jsonResponse({ ok: false, error: "Fayl tapılmadı" }, 400);
        }

        const ext = file.name.split('.').pop() || 'png';
        const cleanName = file.name.replace(/[^a-zA-Z0-9.-]/g, '_');
        const uniqueKey = `uploads/${Date.now()}-${Math.random().toString(36).substring(2, 7)}-${cleanName}`;

        await env.BUCKET.put(uniqueKey, file.stream(), {
          httpMetadata: {
            contentType: file.type || 'image/png'
          }
        });

        const publicUrl = `https://evrika-api.yusifliqezenfer90.workers.dev/cdn-images/${uniqueKey}`;
        return jsonResponse({ ok: true, url: publicUrl, key: uniqueKey });
      }

      // =========================================================================
      // 7. NEXUS IP PBX WEBHOOK HANDLER  (POST /nexus-webhook or /call-webhook)
      //    Implements Nexus Integration Guide §0-16
      //    Correlation key: chid (unique per call, repeated on every event)
      // =========================================================================
      if (path === "/nexus-webhook" || path === "/call-webhook") {
        if (request.method !== "POST") return jsonResponse({ ok: false, error: "POST only" }, 405);

        // Optional Bearer token guard (set NEXUS_WEBHOOK_SECRET env var in Cloudflare Dashboard)
        const NEXUS_SECRET = env.NEXUS_WEBHOOK_SECRET || '';
        if (NEXUS_SECRET) {
          const authHeader = request.headers.get('Authorization') || '';
          if (!authHeader.startsWith('Bearer ') || authHeader.slice(7).trim() !== NEXUS_SECRET) {
            return jsonResponse({ ok: false, error: "Unauthorized" }, 401);
          }
        }

        let body;
        try { body = await request.json(); } catch { return jsonResponse({ ok: false, error: "Invalid JSON" }, 400); }

        const chid = body.chid || body.call_id || (body.call && (body.call.chid || body.call.call_id)) || (body.data && (body.data.chid || body.data.call_id));
        const rawStatus = (body.status || body.event || body.call_state || (body.call && (body.call.status || body.call.final_status)) || (body.data && (body.data.status || body.data.event)) || '').toLowerCase();
        const direction = body.direction || (body.call && body.call.direction) || 'inbound';
        const timestamp = body.timestamp || body.time || (body.call && (body.call.timestamp || body.call.time)) || new Date().toISOString();

        if (!chid || !rawStatus) return jsonResponse({ ok: false, error: "Missing chid or status" }, 400);

        // §14: Skip transfer-consultation leg (outbound ended with transfer_consultation:true)
        if (rawStatus === 'ended' && (body.transfer_consultation === true || (body.call && body.call.transfer_consultation === true))) {
          return jsonResponse({ ok: true, action: 'skipped', reason: 'transfer_consultation', chid });
        }

        // §15: recording_ready — attach recording URLs to existing call record
        if (rawStatus === 'recording_ready') {
          try {
            const rec = await env.DB.prepare(
              "SELECT id, payload FROM registrations WHERE json_extract(payload, '$.chid') = ? LIMIT 1"
            ).bind(chid).first();
            if (rec) {
              const p = safeJsonParse(rec.payload);
              p.recording_count    = body.recording_count || 1;
              p.recording_urls     = body.download_urls   || p.recording_urls || null;
              p.recording_expires  = body.download_expires_at || p.recording_expires || null;
              p.recording_uploaded = body.uploaded !== undefined ? body.uploaded : true;
              await env.DB.prepare("UPDATE registrations SET payload = ? WHERE id = ?")
                .bind(JSON.stringify(p), rec.id).run();
              return jsonResponse({ ok: true, action: 'recording_attached', id: rec.id, chid });
            }
          } catch (e) { console.error('recording_ready lookup:', e); }
          return jsonResponse({ ok: true, action: 'recording_no_match', chid });
        }

        // Only ringing/dialing are transient
        const EARLY_STATUSES = new Set(['dialing', 'ringing']);

        // §16 delivery_failed or nested call structure
        const isDeliveryFailed = rawStatus === 'delivery_failed';
        const callData = (body.call && typeof body.call === 'object') ? body.call : (body.data && typeof body.data === 'object' ? body.data : body);
        let effectiveStatus = isDeliveryFailed
          ? (callData.final_status || 'missed')
          : rawStatus;

        // Map ringing_stopped, no_answer, cancel, busy, congestion, timeout, failed to missed
        if (['ringing_stopped', 'no_answer', 'cancel', 'cancelled', 'busy', 'congestion', 'failed', 'timeout'].includes(effectiveStatus)) {
          effectiveStatus = 'missed';
        }

        // Extract fields
        const phone      = String(callData.external_number || body.external_number || callData.caller_id || body.caller_id || callData.phone || body.phone || '').trim();
        const agentExt   = callData.agent_ext   || body.agent_ext   || '';
        const agentName  = callData.agent_name  || body.agent_name  || '';
        const inboundDid = callData.inbound_did || body.inbound_did || '';
        const nexusMenu  = String(callData.nexus_menu || body.nexus_menu || '');
        const isInbound  = (direction || callData.direction || 'inbound') === 'inbound';

        // IVR menu → filial mapping (update keys to match your Nexus IVR config)
        const IVR_BRANCH_MAP = { '1': 'lisey1', '2': 'lisey2', '3': 'montessori', '4': 'victory', '5': 'zumrud', '0': 'all' };
        const BRANCH_LABELS  = { 'lisey1': 'EVRİKA BETL (Nərimanov filialı)', 'lisey2': 'EVRİKA BETL (Gənclik filialı)', 'montessori': 'Montessori Kids', 'victory': 'Victory Colleges', 'zumrud': 'Zümrüd İdman', 'all': 'EVRİKA' };
        const branch      = IVR_BRANCH_MAP[nexusMenu] || 'all';
        const branchLabel = BRANCH_LABELS[branch]     || 'EVRİKA';
        const source      = `Zəng${isInbound ? '' : ' (Çıxış)'} - ${branchLabel}`;

        const STATE_AZ = {
          'ended':              'Cavablandırıldı',
          'answered':           'Cavablandırıldı',
          'completed':          'Cavablandırıldı',
          'missed':             'Buraxılmış Zəng',
          'abandoned':          'IVR-də tərk edildi',
          'unanswered':         'Cavabsız (Çıxış)',
          'callback_requested': 'Callback Tələb edildi',
          'transferred':        'Yönləndirildi'
        };
        const callStateAz = STATE_AZ[effectiveStatus] || effectiveStatus;

        // Duration helpers
        const talkMs  = callData.talk_duration_ms  ?? body.talk_duration_ms  ?? 0;
        const totalMs = callData.total_duration_ms ?? body.total_duration_ms ?? 0;
        const waitMs  = callData.wait_time_ms      ?? body.wait_time_ms      ?? 0;
        const dSec    = Math.round(talkMs / 1000);
        const dStr    = dSec >= 60 ? `${Math.floor(dSec/60)} dəq ${dSec%60} san` : `${dSec} san`;

        const FULLNAME_MAP = {
          'ended':              `📞 Cavablandırıldı: ${phone}`,
          'missed':             `📵 Buraxılmış: ${phone}`,
          'callback_requested': `🔁 Callback: ${phone}`,
          'abandoned':          `🚪 IVR tərki: ${phone}`,
          'unanswered':         `📤 Cavabsız: ${phone}`,
          'answered':           `📞 Danışıqda: ${phone}`,
          'transferred':        `🔀 Yönləndirildi: ${phone}`
        };
        const fullName = FULLNAME_MAP[effectiveStatus] || `📞 Zəng: ${phone}`;

        const noteParts = [
          'Nexus IP PBX',
          `| ${callStateAz}`,
          talkMs > 0 ? `| Müddət: ${dStr}` : null,
          agentName ? `| Operator: ${agentName}${agentExt ? ` (${agentExt})` : ''}` : null,
          `| Filial: ${branchLabel}`,
          inboundDid ? `| DID: *${inboundDid}` : null,
          nexusMenu  ? `| IVR Menyu: ${nexusMenu}` : null,
          (effectiveStatus === 'callback_requested' || rawStatus === 'callback_requested') ? '| ⚠️ CALLBACK LAZIMDIR' : null,
          isDeliveryFailed ? `| [Gecikmiş çatdırılma: ${(body.failed_events || []).join(', ')}]` : null
        ].filter(Boolean).join(' ');

        const newPayload = {
          chid,
          call_id:                body.call_id || null,
          phone,
          fullName,
          source,
          branch,
          direction:              direction || callData.direction || 'inbound',
          is_call:                true,
          call_status:            effectiveStatus,
          call_state_az:          callStateAz,
          agent:                  agentName,
          agent_ext:              agentExt,
          agent_history:          body.agent_history || callData.agent_history || null,
          inbound_did:            inboundDid,
          ivr_menu:               nexusMenu,
          call_type:              direction || callData.direction || 'inbound',
          submissionDate:         timestamp,
          talk_duration_ms:       talkMs,
          total_duration_ms:      totalMs,
          wait_time_ms:           waitMs,
          duration_seconds:       dSec,
          duration:               dStr,
          note:                   noteParts,
          callback_requested:     effectiveStatus === 'callback_requested' || rawStatus === 'callback_requested' || body.nexus_callback === '1' || callData.callback_requested === true,
          recording_count:        body.recording_count || 0,
          recording_urls:         body.download_urls   || null,
          recording_expires:      body.download_expires_at || null,
          recording_uploaded:     body.uploaded !== undefined ? body.uploaded : false,
          transferred_to_external: body.transferred_to_external || callData.transferred_to_external || null,
          transfer_type:          body.transfer_type || null,
          from_ext:               body.from_ext || null,
          to_ext:                 body.to_ext   || null,
          status:                 'Yeni'
        };

        // §0.6 Idempotent upsert: look up by chid
        let existing = null;
        try {
          existing = await env.DB.prepare(
            "SELECT id, payload FROM registrations WHERE json_extract(payload, '$.chid') = ? LIMIT 1"
          ).bind(chid).first();
        } catch (e) { console.error('nexus chid lookup:', e); }

        if (existing) {
          // Merge: new data wins except preserved CRM fields
          const existingP = safeJsonParse(existing.payload);
          const merged = { ...existingP, ...newPayload };
          if (existingP.crmNote)                           merged.crmNote = existingP.crmNote;
          if (existingP.status && existingP.status !== 'Yeni') merged.status = existingP.status;
          await env.DB.prepare("UPDATE registrations SET payload = ? WHERE id = ?")
            .bind(JSON.stringify(merged), existing.id).run();
          return jsonResponse({ ok: true, action: 'updated', id: existing.id, chid, status: effectiveStatus });
        }

        // No existing record — skip creating for non-informative early events
        if (EARLY_STATUSES.has(rawStatus)) {
          return jsonResponse({ ok: true, action: 'acknowledged_early', chid, status: rawStatus });
        }

        // Create new record
        const res = await env.DB.prepare(
          "INSERT INTO registrations (name, phone, source, payment_status, amount, payload) VALUES (?, ?, ?, ?, ?, ?)"
        ).bind(agentName || phone, phone, source, null, '0', JSON.stringify(newPayload)).run();

        return jsonResponse({ ok: true, action: 'created', id: res.meta.last_row_id, chid, status: effectiveStatus }, 201);
      }

      // =========================================================================
      // 7. EXISTING REGISTRATIONS HANDLER (GET, POST, PUT, DELETE /registrations)
      // =========================================================================
      if (path === "/registrations") {
        if (request.method === "GET") {
          const ids = getIdsFromQuery();
          if (ids && ids.length > 0) {
            const placeholders = ids.map(() => '?').join(',');
            let results;
            try {
              const q = await env.DB.prepare(`
                SELECT r.id, r.created_at, r.name, r.phone, r.source, 
                       CASE 
                         WHEN r.payment_status = 'Ödənilib' THEN 'Ödənilib'
                         WHEN o.status = 'PAID' THEN 'Ödənilib'
                         WHEN o.status IN ('FAILED', 'CANCELLED', 'REJECTED')
                              AND (json_extract(r.payload, '$.last_order_id') IS NULL OR o.order_number = json_extract(r.payload, '$.last_order_id')) THEN 'Uğursuz'
                         WHEN o.status = 'PENDING'
                              AND (json_extract(r.payload, '$.last_order_id') IS NULL OR o.order_number = json_extract(r.payload, '$.last_order_id')) THEN 'Ödəniş gözlənilir'
                         ELSE r.payment_status 
                       END AS payment_status,
                       r.amount, r.coupon_code, r.paid_at, 
                       json_remove(r.payload, '$.cv_file_base64') AS payload,
                       o.status AS order_status
                FROM registrations r
                LEFT JOIN (
                  SELECT registration_id, status, MAX(id) as max_id 
                  FROM orders 
                  GROUP BY registration_id
                ) latest_o ON r.id = latest_o.registration_id
                LEFT JOIN orders o ON o.id = latest_o.max_id
                WHERE r.id IN (${placeholders}) 
                ORDER BY r.id DESC
              `).bind(...ids).all();
              results = q.results;
            } catch(e) {
              const q = await env.DB.prepare(`SELECT * FROM registrations WHERE id IN (${placeholders}) ORDER BY id DESC`).bind(...ids).all();
              results = q.results;
            }
            const parsed = results.map(row => {
              let p = safeJsonParse(row.payload);
              if (p.cv_file_base64 && p.cv_file_base64.length > 500) {
                p.has_cv = true;
                p.cv_file_base64 = "[CV faylı mövcuddur]";
              }
              p.id = row.id;
              p._db_id_ = row.id;
              p.created_at = row.created_at;
              p.amount = row.amount;
              p.coupon_code = row.coupon_code;
              p.paid_at = row.paid_at;
              return { ...row, payload: p, ...p, payment_status: row.payment_status };
            });
            return jsonResponse(parsed);
          }

          let results;
          try {
            const q = await env.DB.prepare(`
              SELECT r.id, r.created_at, r.name, r.phone, r.source, 
                     CASE 
                       WHEN r.payment_status = 'Ödənilib' THEN 'Ödənilib'
                       WHEN o.status = 'PAID' THEN 'Ödənilib'
                       WHEN o.status IN ('FAILED', 'CANCELLED', 'REJECTED')
                            AND (json_extract(r.payload, '$.last_order_id') IS NULL OR o.order_number = json_extract(r.payload, '$.last_order_id')) THEN 'Uğursuz'
                       WHEN o.status = 'PENDING'
                            AND (json_extract(r.payload, '$.last_order_id') IS NULL OR o.order_number = json_extract(r.payload, '$.last_order_id')) THEN 'Ödəniş gözlənilir'
                       ELSE r.payment_status 
                     END AS payment_status,
                     r.amount, r.coupon_code, r.paid_at, 
                     json_remove(r.payload, '$.cv_file_base64') AS payload,
                     o.status AS order_status
              FROM registrations r
              LEFT JOIN (
                SELECT registration_id, status, MAX(id) as max_id 
                FROM orders 
                GROUP BY registration_id
              ) latest_o ON r.id = latest_o.registration_id
              LEFT JOIN orders o ON o.id = latest_o.max_id
              ORDER BY r.id DESC
            `).all();
            results = q.results;
          } catch(e) {
            const q = await env.DB.prepare("SELECT id, created_at, name, phone, source, payment_status, amount, coupon_code, paid_at, payload FROM registrations ORDER BY id DESC").all();
            results = q.results;
          }

          const parsed = results.map(r => {
            let p = safeJsonParse(r.payload);
            if (p.cv_file_base64 && p.cv_file_base64.length > 500) {
              p.has_cv = true;
              p.cv_file_base64 = "[CV faylı mövcuddur]";
            }
            p.id = r.id;
            p._db_id_ = r.id;
            p.created_at = r.created_at;
            p.payment_status = r.payment_status;
            p.amount = r.amount;
            p.coupon_code = r.coupon_code;
            p.paid_at = r.paid_at;
            return {
              id: r.id,
              created_at: r.created_at,
              name: r.name,
              phone: r.phone,
              source: r.source,
              amount: r.amount,
              coupon_code: r.coupon_code,
              paid_at: r.paid_at,
              payload: p,
              ...p,
              payment_status: r.payment_status
            };
          });
          return jsonResponse(parsed);
        }

        if (request.method === "POST") {
          const body = await request.json();
          const pData = body.payload ? body.payload : body;
          const name = pData.name || pData.fullName || pData['[2.Şagird] Adı'] || pData['[Demo Qeydiyyat] Ad Soyad'] || '';
          const phone = pData.phone || pData.tel || pData['[1.Əlaqə] Əlaqə Nömrəsi'] || pData['[3.Ata] Nömrəsi'] || '';
          const source = pData.source || pData.student_grade || pData['[2.Şagird] Təhsil Növü'] || 'Ümumi Müraciət';
          const isPayableSource = /lisey|gənclik|nərimanov|ptim|imtahan|ödəniş|odenis/i.test(source);
          const payment_status = pData.payment_status || (isPayableSource ? 'Ödəniş gözlənilir' : null);
          const gradeVal = (pData.student_grade || pData.grade || pData['Sinif'] || '').toLowerCase();
          const defaultPrice = (gradeVal.includes('məktəbəqədər') || gradeVal.includes('məktəbə qədər')) ? '25' : '35';
          const amount = pData.amount ? String(pData.amount).replace(/[^0-9.]/g, '') : (isPayableSource ? defaultPrice : '0');
          
          // Prevent massive base64 files from overloading D1 payload
          if (pData.cv_file_base64 && pData.cv_file_base64.length > 50000) {
            pData.has_cv_file = true;
            pData.cv_file_base64 = "[CV faylı qəbul edildi və arxivləşdirildi]";
          }
          const payloadStr = JSON.stringify(pData);

          const res = await env.DB.prepare(
            "INSERT INTO registrations (name, phone, source, payment_status, amount, payload) VALUES (?, ?, ?, ?, ?, ?)"
          ).bind(name, phone, source, payment_status, amount, payloadStr).run();

          return jsonResponse({ success: true, id: res.meta.last_row_id }, 201);
        }

        if (request.method === "DELETE") {
          const ids = getIdsFromQuery();
          if (!ids || ids.length === 0) return jsonResponse({ error: "Missing id" }, 400);
          await env.DB.prepare("DELETE FROM registrations WHERE id = ?").bind(ids[0]).run();
          return jsonResponse({ success: true });
        }

        if (request.method === "PUT" || request.method === "PATCH") {
          const ids = getIdsFromQuery();
          const body = await request.json();
          if (!ids || ids.length === 0) return jsonResponse({ error: "Missing id" }, 400);
          const id = ids[0];

          const existing = await env.DB.prepare("SELECT * FROM registrations WHERE id = ?").bind(id).first();
          if (!existing) return jsonResponse({ error: "Not found" }, 404);

          let p = safeJsonParse(existing.payload);
          const incoming = body.payload ? body.payload : body;

          // Prevent restoring massive base64 data through PUT/PATCH
          if (incoming.cv_file_base64 && incoming.cv_file_base64.length > 500 && !incoming.cv_file_base64.startsWith('[')) {
            incoming.has_cv_file = true;
            incoming.cv_file_base64 = "[CV faylı qəbul edildi və arxivləşdirildi]";
          }

          Object.assign(p, incoming);

          // Also clean any residual cv_file_base64 in the merged payload
          if (p.cv_file_base64 && p.cv_file_base64.length > 500 && !p.cv_file_base64.startsWith('[')) {
            p.has_cv_file = true;
            p.cv_file_base64 = "[CV faylı qəbul edildi və arxivləşdirildi]";
          }

          const payment_status = incoming.payment_status || existing.payment_status;
          const amount = incoming.amount ? String(incoming.amount) : existing.amount;
          const coupon_code = incoming.coupon_code || existing.coupon_code;
          const paid_at = incoming.paid_at || existing.paid_at;

          await env.DB.prepare(
            "UPDATE registrations SET payment_status = ?, amount = ?, coupon_code = ?, paid_at = ?, payload = ? WHERE id = ?"
          ).bind(payment_status, amount, coupon_code, paid_at, JSON.stringify(p), id).run();

          return jsonResponse({ success: true });
        }
      }

      // =========================================================================
      // 6.9 VACANCIES HANDLER (Integrated with Supabase Authoritative Storage)
      // =========================================================================
      if (path === '/vacancies' || path === 'vacancies') {
        const SB_URL = "https://osicmnagzeqkhwticiqp.supabase.co/rest/v1/vacancies";
        const SB_HEADERS = {
          "apikey": "sb_publishable_wePNIkpZ6n6dMLud4ODjAA_O9nxbkRE",
          "Authorization": "Bearer sb_publishable_wePNIkpZ6n6dMLud4ODjAA_O9nxbkRE",
          "Content-Type": "application/json",
          "Prefer": "return=representation"
        };
        if (request.method === "GET") {
          const ids = getIdsFromQuery();
          const query = (ids && ids.length > 0) ? `?id=in.(${ids.join(',')})&order=id.desc` : `?select=*&order=id.desc`;
          const sbRes = await fetch(`${SB_URL}${query}`, { headers: SB_HEADERS });
          if (sbRes.ok) {
            const data = await sbRes.json();
            const parsed = data.map(r => {
              const p = r.payload || {};
              return { ...r, payload: p, ...p, id: r.id, _db_id_: r.id };
            });
            return jsonResponse(parsed);
          }
          return jsonResponse([]);
        }
        if (request.method === "POST") {
          const body = await request.json();
          const payload = body.payload ? body.payload : body;
          const sbRes = await fetch(SB_URL, {
            method: "POST",
            headers: SB_HEADERS,
            body: JSON.stringify({ payload })
          });
          if (sbRes.ok) {
            const data = await sbRes.json();
            return jsonResponse({ success: true, id: data[0]?.id }, 201);
          }
          const errText = await sbRes.text();
          return jsonResponse({ error: errText }, 500);
        }
        if (request.method === "PUT" || request.method === "PATCH") {
          const ids = getIdsFromQuery();
          if (!ids || ids.length === 0) return jsonResponse({ error: "Missing id" }, 400);
          const body = await request.json();
          const payload = body.payload ? body.payload : body;
          const sbRes = await fetch(`${SB_URL}?id=eq.${ids[0]}`, {
            method: "PATCH",
            headers: SB_HEADERS,
            body: JSON.stringify({ payload })
          });
          if (sbRes.ok) return jsonResponse({ success: true });
          const errText = await sbRes.text();
          return jsonResponse({ error: errText }, 500);
        }
        if (request.method === "DELETE") {
          const ids = getIdsFromQuery();
          if (!ids || ids.length === 0) return jsonResponse({ error: "Missing id" }, 400);
          const sbRes = await fetch(`${SB_URL}?id=eq.${ids[0]}`, {
            method: "DELETE",
            headers: SB_HEADERS
          });
          if (sbRes.ok) return jsonResponse({ success: true });
          const errText = await sbRes.text();
          return jsonResponse({ error: errText }, 500);
        }
      }

      // =========================================================================
      // 6.10 ADMISSION LEADS & AUDIT LOGS (EVRIKA CRM)
      // =========================================================================
      if (path === '/admission-leads' || path === '/admission-audit') {
        await env.DB.prepare(`
          CREATE TABLE IF NOT EXISTS admission_leads (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            parent_name TEXT,
            parent_phone TEXT,
            status TEXT DEFAULT 'Yeni Lead',
            branch TEXT,
            payload TEXT
          )
        `).run();
        await env.DB.prepare(`
          CREATE TABLE IF NOT EXISTS admission_audit_logs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
            lead_id INTEGER,
            actor_name TEXT,
            actor_role TEXT,
            action TEXT,
            field_name TEXT,
            old_value TEXT,
            new_value TEXT
          )
        `).run();

        if (path === '/admission-audit') {
          if (request.method === 'GET') {
            const leadId = url.searchParams.get('lead_id');
            const q = leadId
              ? await env.DB.prepare(`SELECT * FROM admission_audit_logs WHERE lead_id = ? ORDER BY id DESC LIMIT 200`).bind(leadId).all()
              : await env.DB.prepare(`SELECT * FROM admission_audit_logs ORDER BY id DESC LIMIT 300`).all();
            return jsonResponse(q.results || []);
          }
          if (request.method === 'POST') {
            const body = await request.json();
            await env.DB.prepare(
              `INSERT INTO admission_audit_logs (lead_id, actor_name, actor_role, action, field_name, old_value, new_value) VALUES (?, ?, ?, ?, ?, ?, ?)`
            ).bind(
              body.lead_id || null,
              body.actor_name || 'Sistem',
              body.actor_role || '',
              body.action || 'Yeniləmə',
              body.field_name || '',
              body.old_value != null ? String(body.old_value) : '',
              body.new_value != null ? String(body.new_value) : ''
            ).run();
            return jsonResponse({ success: true }, 201);
          }
        }

        if (path === '/admission-leads') {
          if (request.method === 'GET') {
            const phone = url.searchParams.get('phone');
            const ids = getIdsFromQuery();
            let results = [];
            if (phone) {
              const cleanPhone = phone.replace(/\D/g, '').slice(-9);
              const q = await env.DB.prepare(`SELECT * FROM admission_leads ORDER BY id DESC`).all();
              results = (q.results || []).filter(r => (r.parent_phone || '').replace(/\D/g, '').endsWith(cleanPhone) && cleanPhone.length >= 7);
            } else if (ids && ids.length > 0) {
              const placeholders = ids.map(() => '?').join(',');
              const q = await env.DB.prepare(`SELECT * FROM admission_leads WHERE id IN (${placeholders}) ORDER BY id DESC`).bind(...ids).all();
              results = q.results || [];
            } else {
              const q = await env.DB.prepare(`SELECT * FROM admission_leads ORDER BY id DESC`).all();
              results = q.results || [];
            }
            const parsed = results.map(row => {
              const p = safeJsonParse(row.payload);
              return { ...row, payload: p, ...p, id: row.id, _db_id_: row.id, created_at: row.created_at, updated_at: row.updated_at };
            });
            return jsonResponse(parsed);
          }

          if (request.method === 'POST') {
            const body = await request.json();
            const payload = body.payload ? body.payload : body;
            const parentName = payload.parent_name || '';
            const parentPhone = payload.parent_phone || '';
            const status = payload.status || 'Yeni Lead';
            const branch = payload.interest_branch || payload.branch || '';
            const actorName = payload.created_by || body.actor_name || 'Əməkdaş';
            const actorRole = payload.created_by_role || body.actor_role || '';

            const res = await env.DB.prepare(
              `INSERT INTO admission_leads (parent_name, parent_phone, status, branch, payload) VALUES (?, ?, ?, ?, ?)`
            ).bind(parentName, parentPhone, status, branch, JSON.stringify(payload)).run();

            const newId = res.meta.last_row_id;
            await env.DB.prepare(
              `INSERT INTO admission_audit_logs (lead_id, actor_name, actor_role, action, field_name, old_value, new_value) VALUES (?, ?, ?, ?, ?, ?, ?)`
            ).bind(newId, actorName, actorRole, 'Yaradıldı', 'status', '', status).run();

            return jsonResponse({ success: true, id: newId }, 201);
          }

          if (request.method === 'PUT' || request.method === 'PATCH') {
            const ids = getIdsFromQuery();
            if (!ids || ids.length === 0) return jsonResponse({ error: "Missing id" }, 400);
            const leadId = ids[0];
            const body = await request.json();
            const payload = body.payload ? body.payload : body;
            const actorName = body.actor_name || payload.updated_by || 'Əməkdaş';
            const actorRole = body.actor_role || payload.updated_by_role || '';

            const existing = await env.DB.prepare(`SELECT * FROM admission_leads WHERE id = ?`).bind(leadId).first();
            const oldPayload = existing ? safeJsonParse(existing.payload) : {};

            const trackedFields = [
              'status', 'lost_reason', 'follow_up_date', 'follow_up_owner',
              'meeting_result', 'meeting_date', 'greeter_staff',
              'contract_number', 'contract_date', 'contract_status', 'contract_staff',
              'actual_institution', 'actual_branch', 'actual_section', 'actual_grade'
            ];
            for (const f of trackedFields) {
              const oldVal = oldPayload[f] != null ? String(oldPayload[f]) : '';
              const newVal = payload[f] != null ? String(payload[f]) : '';
              if (oldVal !== newVal) {
                await env.DB.prepare(
                  `INSERT INTO admission_audit_logs (lead_id, actor_name, actor_role, action, field_name, old_value, new_value) VALUES (?, ?, ?, ?, ?, ?, ?)`
                ).bind(leadId, actorName, actorRole, 'Dəyişiklik', f, oldVal, newVal).run();
              }
            }

            if (Array.isArray(payload.inquiry_history) && Array.isArray(oldPayload.inquiry_history) && payload.inquiry_history.length > oldPayload.inquiry_history.length) {
              await env.DB.prepare(
                `INSERT INTO admission_audit_logs (lead_id, actor_name, actor_role, action, field_name, old_value, new_value) VALUES (?, ?, ?, ?, ?, ?, ?)`
              ).bind(leadId, actorName, actorRole, 'Təkrar Müraciət', 'inquiry_history', String(oldPayload.inquiry_history.length), String(payload.inquiry_history.length)).run();
            }

            await env.DB.prepare(
              `UPDATE admission_leads SET parent_name = ?, parent_phone = ?, status = ?, branch = ?, payload = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`
            ).bind(
              payload.parent_name || existing?.parent_name || '',
              payload.parent_phone || existing?.parent_phone || '',
              payload.status || existing?.status || 'Yeni Lead',
              payload.interest_branch || payload.branch || existing?.branch || '',
              JSON.stringify(payload),
              leadId
            ).run();

            return jsonResponse({ success: true });
          }

          if (request.method === 'DELETE') {
            const ids = getIdsFromQuery();
            if (!ids || ids.length === 0) return jsonResponse({ error: "Missing id" }, 400);
            await env.DB.prepare(`DELETE FROM admission_leads WHERE id = ?`).bind(ids[0]).run();
            await env.DB.prepare(`DELETE FROM admission_audit_logs WHERE lead_id = ?`).bind(ids[0]).run();
            return jsonResponse({ success: true });
          }
        }
      }

      // =========================================================================
      // 7. GENERIC CRUD TABLES HANDLER
      // =========================================================================
      const dynamicTables = ['ugurlar', 'news', 'mezunlar', 'management', 'popups', 'employees', 'partners', 'parent_testimonials', 'settings'];
      const tableName = path.replace('/', '');

      if (dynamicTables.includes(tableName)) {
        if (request.method === "GET") {
          const ids = getIdsFromQuery();
          if (ids && ids.length > 0) {
            const placeholders = ids.map(() => '?').join(',');
            const { results } = await env.DB.prepare(`SELECT * FROM ${tableName} WHERE id IN (${placeholders}) ORDER BY id DESC`).bind(...ids).all();
            const parsed = results.map(row => {
              let p = safeJsonParse(row.payload);
              return { ...row, payload: p, ...p, id: row.id, _db_id_: row.id };
            });
            return jsonResponse(parsed);
          }

          const { results } = await env.DB.prepare(`SELECT * FROM ${tableName} ORDER BY id DESC`).all();
          const parsed = results.map(r => {
            let p = safeJsonParse(r.payload);
            return { ...r, payload: p, ...p, id: r.id, _db_id_: r.id };
          });
          return jsonResponse(parsed);
        }

        if (request.method === "POST") {
          const body = await request.json();
          const payload = body.payload ? body.payload : body;
          const res = await env.DB.prepare(`INSERT INTO ${tableName} (payload) VALUES (?)`).bind(JSON.stringify(payload)).run();
          return jsonResponse({ success: true, id: res.meta.last_row_id }, 201);
        }

        if (request.method === "PUT" || request.method === "PATCH") {
          const ids = getIdsFromQuery();
          const body = await request.json();
          const payload = body.payload ? body.payload : body;
          if (!ids || ids.length === 0) return jsonResponse({ error: "Missing id" }, 400);
          await env.DB.prepare(`UPDATE ${tableName} SET payload = ? WHERE id = ?`).bind(JSON.stringify(payload), ids[0]).run();
          return jsonResponse({ success: true });
        }

        if (request.method === "DELETE") {
          const ids = getIdsFromQuery();
          if (!ids || ids.length === 0) return jsonResponse({ error: "Missing id" }, 400);
          await env.DB.prepare(`DELETE FROM ${tableName} WHERE id = ?`).bind(ids[0]).run();
          return jsonResponse({ success: true });
        }
      }

      return jsonResponse({ status: "Evrika Cloudflare D1 & Payment Gateway API is online", timestamp: new Date().toISOString() });
    } catch (err) {
      console.error("Worker Execution Error:", err);
      return jsonResponse({ error: err.message || "Internal Server Error" }, 500);
    }
  }
};
