import nodemailer from 'nodemailer';

const CF_BASE_URL = "https://evrika-api.yusifliqezenfer90.workers.dev";

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ message: 'Only POST requests allowed' });
  }

  const {
    dbId,
    toEmail,
    parentName,
    studentName,
    branch,
    feedbackType,
    originalMessage,
    replyMessage,
    assignedTo,
    submissionDate
  } = req.body || {};

  const cleanDbId = dbId ? parseInt(String(dbId).replace(/\D/g, ''), 10) : null;
  const targetEmail = String(toEmail || '').trim();
  const cleanReply = String(replyMessage || '').trim();

  if (!targetEmail || !targetEmail.includes('@')) {
    return res.status(400).json({ message: 'Düzgün e-poçt ünvanı daxil edin.' });
  }
  if (!cleanReply) {
    return res.status(400).json({ message: 'Cavab mətni boş ola bilməz.' });
  }

  const transporter = nodemailer.createTransport({
    service: 'gmail',
    auth: {
      user: process.env.EMAIL_USER || 'yusifliqezenfer90@gmail.com',
      pass: process.env.EMAIL_PASS || 'rpgxzocjbyrefdlj'
    }
  });

  const safeParent = escapeHtml(parentName || 'Hörmətli Valideyn');
  const safeStudent = escapeHtml(studentName || '');
  const safeBranch = escapeHtml(branch || 'Evrika Təhsil Ekosistemi');
  const safeType = escapeHtml(feedbackType || 'Sorğu / Rəy');
  const safeOrig = escapeHtml(originalMessage || '');
  const safeReply = escapeHtml(cleanReply).replace(/\n/g, '<br>');
  const safeAssigned = escapeHtml(assignedTo || '');
  const safeSubDate = escapeHtml(submissionDate || '');

  const repliedAtIso = new Date().toISOString();

  const subject = 'Valideyn Sorğunuza Cavab — Evrika Təhsil Ekosistemi';
  const htmlBody = `
      <div style="font-family: 'Segoe UI', Arial, sans-serif; max-width: 640px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 14px; overflow: hidden; background: #ffffff;">
        <div style="background: linear-gradient(135deg, #1E3A8A 0%, #8B1A2B 100%); padding: 28px 30px; color: #ffffff;">
          <h1 style="margin: 0; font-size: 20px; font-weight: 800;">Valideyn Sorğunuza Cavab</h1>
          <p style="margin: 6px 0 0; font-size: 13px; opacity: 0.9;">${safeBranch}</p>
        </div>

        <div style="padding: 28px 30px; color: #1e293b;">
          <p style="font-size: 15px; margin: 0 0 14px;">Hörmətli <b>${safeParent}</b>,</p>
          <p style="font-size: 14px; color: #475569; line-height: 1.6; margin: 0 0 20px;">
            Evrika Təhsil Ekosisteminə ünvanladığınız müraciətə baxılmış və aşağıdakı cavab hazırlanmışdır:
          </p>

          ${safeOrig ? `
          <div style="background: #f8fafc; border-left: 4px solid #94a3b8; padding: 14px 16px; border-radius: 8px; margin-bottom: 18px;">
            <div style="font-size: 11px; font-weight: 700; color: #64748b; text-transform: uppercase; margin-bottom: 6px;">
              Sizin Müraciətiniz (${safeType})${safeSubDate ? ` • ${safeSubDate}` : ''}
            </div>
            <div style="font-size: 13.5px; color: #334155; line-height: 1.55; white-space: pre-wrap;">${safeOrig}</div>
          </div>
          ` : ''}

          <div style="background: #f0fdf4; border: 1px solid #bbf7d0; border-left: 4px solid #10b981; padding: 16px 18px; border-radius: 8px; margin-bottom: 20px;">
            <div style="font-size: 11px; font-weight: 800; color: #047857; text-transform: uppercase; margin-bottom: 8px;">
              Rəsmi Cavab
            </div>
            <div style="font-size: 14.5px; color: #0f172a; line-height: 1.65;">${safeReply}</div>
          </div>

          ${(safeStudent || safeAssigned) ? `
          <div style="font-size: 12.5px; color: #64748b; border-top: 1px solid #e2e8f0; padding-top: 14px; line-height: 1.6;">
            ${safeStudent ? `<div><b>Şagird:</b> ${safeStudent}</div>` : ''}
            ${safeAssigned ? `<div><b>Məsul əməkdaş:</b> ${safeAssigned}</div>` : ''}
          </div>
          ` : ''}
        </div>

        <div style="background: #f1f5f9; padding: 14px 20px; text-align: center; font-size: 12px; color: #64748b;">
          © 2026 Evrika Təhsil Ekosistemi. Bütün hüquqlar qorunur.
        </div>
      </div>
    `;

  try {
    let sentViaResend = false;
    let resendErrText = '';
    const resendApiKey = process.env.RESEND_API_KEY;
    if (resendApiKey) {
      try {
        const resendRes = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${resendApiKey}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            from: 'Evrika Liseyi <evrikafest@evrikaliseyi.edu.az>',
            reply_to: 'evrikafest@evrikaliseyi.edu.az',
            to: [targetEmail],
            subject,
            html: htmlBody
          })
        });
        if (resendRes.ok) {
          sentViaResend = true;
        } else {
          resendErrText = await resendRes.text();
          console.error('Resend survey reply error:', resendErrText);
        }
      } catch (resendErr) {
        resendErrText = resendErr.message;
        console.error('Resend fetch error:', resendErr);
      }
    }

    if (!sentViaResend) {
      const transporter = nodemailer.createTransport({
        service: 'gmail',
        auth: {
          user: process.env.EMAIL_USER || 'yusifliqezenfer90@gmail.com',
          pass: process.env.EMAIL_PASS || 'rpgxzocjbyrefdlj'
        }
      });

      await transporter.sendMail({
        from: '"Evrika Təhsil Ekosistemi" <' + (process.env.EMAIL_USER || 'yusifliqezenfer90@gmail.com') + '>',
        to: targetEmail,
        subject,
        html: htmlBody
      });
    }

    if (cleanDbId && !isNaN(cleanDbId)) {
      try {
        await fetch(`${CF_BASE_URL}/api/registrations?id=${cleanDbId}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            status: 'Cavablandırıldı',
            assigned_to: assignedTo || '',
            responsible: assignedTo || '',
            response_note: cleanReply,
            response_date: repliedAtIso,
            replied_at: repliedAtIso,
            reply_email_sent: true,
            reply_email_to: targetEmail,
            email: targetEmail,
            parent_email: targetEmail
          })
        });
      } catch (dbErr) {
        console.warn("Could not update D1 record after survey reply email:", dbErr);
      }
    }

    return res.status(200).json({ ok: true, replied_at: repliedAtIso, to: targetEmail });
  } catch (error) {
    console.error('Error sending survey reply email:', error);
    return res.status(500).json({ message: 'E-poçt göndərilərkən xəta baş verdi', error: error.message });
  }
}
