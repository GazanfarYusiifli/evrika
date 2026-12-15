import nodemailer from 'nodemailer';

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
    toEmail,
    evName,
    cat,
    payStatus,
    dt,
    festCode,
    team,
    school,
    pCount,
    participants,
    mentor,
    mentorPhone,
    guardian,
    phone,
    email,
    pdfBase64,
    pdfFilename
  } = req.body || {};

  const targetEmail = String(toEmail || '').trim();
  if (!targetEmail || !targetEmail.includes('@')) {
    return res.status(400).json({ message: 'Düzgün e-mail ünvanı daxil edin.' });
  }

  const transporter = nodemailer.createTransport({
    service: 'gmail',
    auth: {
      user: process.env.EMAIL_USER || 'yusifliqezenfer90@gmail.com',
      pass: process.env.EMAIL_PASS || 'rpgxzocjbyrefdlj'
    }
  });

  const esc = (v) => String(v ?? '-')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

  const participantRows = String(participants || '-')
    .split(';')
    .map(s => s.trim())
    .filter(Boolean)
    .map((pItem, idx) => `<li style="margin:4px 0;color:#1e293b;"><b>${idx + 1}.</b> ${esc(pItem)}</li>`)
    .join('');

  const mailOptions = {
    from: '"Evrika CRM" <' + (process.env.EMAIL_USER || 'yusifliqezenfer90@gmail.com') + '>',
    to: targetEmail,
    subject: `${evName || 'EVRİKA FEST 2027'} — Qeydiyyat Detalları (${festCode || ''})`,
    html: `
      <div style="font-family: Arial, sans-serif; max-width: 640px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 14px; overflow: hidden; background: #ffffff;">
        <div style="background: #8B1A2B; padding: 24px 28px; color: #ffffff;">
          <div style="font-size: 12px; text-transform: uppercase; letter-spacing: 1px; opacity: 0.85;">EVRİKA TƏHSİL EKOSİSTEMİ</div>
          <h1 style="margin: 6px 0 0; font-size: 22px;">${esc(evName || 'EVRİKA FEST 2027')} — Qeydiyyat Detalları</h1>
        </div>
        <div style="padding: 24px 28px; color: #1e293b;">
          <div style="display: flex; justify-content: space-between; align-items: center; background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 10px; padding: 14px 16px; margin-bottom: 18px;">
            <div>
              <div style="font-size: 11px; color: #64748b; font-weight: bold; text-transform: uppercase;">Kateqoriya</div>
              <div style="font-size: 16px; font-weight: bold; color: #0f172a; margin-top: 2px;">${esc(cat)} • 55 AZN</div>
              <div style="font-size: 12px; color: #64748b; margin-top: 4px;">Tarix: ${esc(dt || '-')}</div>
            </div>
            <div style="text-align: right;">
              <span style="display: inline-block; padding: 5px 12px; border-radius: 999px; background: #ecfdf5; color: #047857; border: 1px solid #a7f3d0; font-size: 12px; font-weight: bold;">${esc(payStatus)}</span>
            </div>
          </div>

          <table style="width: 100%; border-collapse: collapse; font-size: 14px;">
            <tr><td style="padding: 8px 0; color: #64748b; width: 42%;">Komandanın adı:</td><td style="padding: 8px 0; font-weight: bold;">${esc(team)}</td></tr>
            <tr><td style="padding: 8px 0; color: #64748b;">Məktəbin adı:</td><td style="padding: 8px 0; font-weight: bold;">${esc(school)}</td></tr>
            <tr><td style="padding: 8px 0; color: #64748b;">İştirakçı sayı:</td><td style="padding: 8px 0; font-weight: bold;">${esc(pCount)} nəfər</td></tr>
            <tr><td style="padding: 8px 0; color: #64748b;">Mentor:</td><td style="padding: 8px 0; font-weight: bold;">${esc(mentor)} (${esc(mentorPhone)})</td></tr>
            <tr><td style="padding: 8px 0; color: #64748b;">Valideyn / Əlaqə:</td><td style="padding: 8px 0; font-weight: bold;">${esc(guardian)} • ${esc(phone)}</td></tr>
            <tr><td style="padding: 8px 0; color: #64748b;">Qeydiyyat E-maili:</td><td style="padding: 8px 0; font-weight: bold;">${esc(email)}</td></tr>
          </table>

          ${participantRows ? `<div style="margin-top: 14px; padding-top: 12px; border-top: 1px solid #e2e8f0;"><div style="font-size: 12px; color: #64748b; font-weight: bold; text-transform: uppercase; margin-bottom: 6px;">İştirakçılar</div><ul style="margin: 0; padding-left: 18px;">${participantRows}</ul></div>` : ''}
        </div>
        <div style="background: #f1f5f9; padding: 14px; text-align: center; font-size: 12px; color: #64748b;">
          © 2026 Evrika Təhsil Ekosistemi · EVRIKA CRM
        </div>
      </div>
    `
  };

  if (pdfBase64 && typeof pdfBase64 === 'string') {
    const cleanB64 = pdfBase64.replace(/^data:application\/pdf;base64,/, '');
    mailOptions.attachments = [
      {
        filename: pdfFilename || `${(festCode || 'Evrika_Event').replace(/[^a-zA-Z0-9_-]/g, '_')}_detallar.pdf`,
        content: Buffer.from(cleanB64, 'base64'),
        contentType: 'application/pdf'
      }
    ];
  }

  try {
    await transporter.sendMail(mailOptions);
    return res.status(200).json({ success: true, message: 'PDF və detallar e-mailə uğurla göndərildi!' });
  } catch (err) {
    console.error('send-event-share error:', err);
    return res.status(500).json({ message: 'E-mail göndərilə bilmədi: ' + err.message });
  }
}
