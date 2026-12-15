import nodemailer from 'nodemailer';

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ message: 'Only POST requests allowed' });

  const {
    toEmail,
    fullName,
    kindLabel,
    amount,
    orderNum,
    branchLabel,
    phone,
    date,
    customSubject,
    customMessage
  } = req.body || {};

  const targetEmail = String(toEmail || '').trim();
  if (!targetEmail || !targetEmail.includes('@')) {
    return res.status(400).json({ message: 'Düzgün e-mail ünvanı daxil edin.' });
  }

  const senderEmail = process.env.EMAIL_USER || 'yusifliqezenfer90@gmail.com';
  const transporter = nodemailer.createTransport({
    service: 'gmail',
    auth: {
      user: senderEmail,
      pass: process.env.EMAIL_PASS || 'rpgxzocjbyrefdlj'
    }
  });

  const esc = (v) => String(v ?? '-')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

  const subject = (customSubject && String(customSubject).trim())
    ? String(customSubject).trim()
    : `Evrika Liseyi — Kupon və Ödəniş Məlumatı (${orderNum || ''})`;

  const msgBody = (customMessage && String(customMessage).trim())
    ? String(customMessage).trim()
    : `Hörmətli ${fullName || 'valideyn'}, Evrika Liseyi üzrə ${kindLabel || 'kupon'} ödənişiniz (${amount || 0} AZN, Sifariş №: ${orderNum || '-'}) təsdiqlənmişdir.`;

  const plainText = [
    msgBody,
    '',
    `Kart sahibi / Ad: ${fullName || '-'}`,
    `Növ: ${kindLabel || '-'}`,
    `Məbləğ: ${amount || 0} AZN`,
    `Sifariş №: ${orderNum || '-'}`,
    `Filial: ${branchLabel || '-'}`,
    `Əlaqə: ${phone || '-'}`,
    `Tarix: ${date || '-'}`,
    '',
    'Hörmətlə,',
    'Evrika Liseyi'
  ].join('\n');

  const mailOptions = {
    from: `"Evrika Liseyi" <${senderEmail}>`,
    replyTo: senderEmail,
    to: targetEmail,
    subject,
    text: plainText,
    html: `
      <div style="font-family: Arial, sans-serif; max-width: 620px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 14px; overflow: hidden; background: #ffffff;">
        <div style="background: #8B1A2B; padding: 22px 26px; color: #ffffff;">
          <div style="font-size: 12px; opacity: 0.85;">Evrika Təhsil Ekosistemi</div>
          <h1 style="margin: 6px 0 0; font-size: 20px;">Kupon və Ödəniş Məlumatı</h1>
        </div>
        <div style="padding: 24px 26px; color: #1e293b;">
          <p style="font-size: 14.5px; line-height: 1.6; color: #334155; margin: 0 0 18px; white-space: pre-line;">${esc(msgBody)}</p>
          <table style="width: 100%; border-collapse: collapse; font-size: 14px; background: #f8fafc; border-radius: 10px;">
            <tr><td style="padding: 10px 14px; color: #64748b; width: 42%;">Ad / Kart sahibi:</td><td style="padding: 10px 14px; font-weight: bold;">${esc(fullName)}</td></tr>
            <tr><td style="padding: 10px 14px; color: #64748b;">Kupon növü:</td><td style="padding: 10px 14px; font-weight: bold;">${esc(kindLabel)}</td></tr>
            <tr><td style="padding: 10px 14px; color: #64748b;">Məbləğ:</td><td style="padding: 10px 14px; font-weight: bold;">${esc(amount)} AZN</td></tr>
            <tr><td style="padding: 10px 14px; color: #64748b;">Sifariş №:</td><td style="padding: 10px 14px; font-weight: bold;">${esc(orderNum)}</td></tr>
            <tr><td style="padding: 10px 14px; color: #64748b;">Filial:</td><td style="padding: 10px 14px; font-weight: bold;">${esc(branchLabel)}</td></tr>
            <tr><td style="padding: 10px 14px; color: #64748b;">Tarix:</td><td style="padding: 10px 14px; font-weight: bold;">${esc(date)}</td></tr>
          </table>
        </div>
        <div style="background: #f1f5f9; padding: 14px; text-align: center; font-size: 12px; color: #64748b;">
          © 2026 Evrika Liseyi · Bakı, Azərbaycan
        </div>
      </div>
    `
  };

  try {
    await transporter.sendMail(mailOptions);
    return res.status(200).json({ success: true });
  } catch (err) {
    console.error('send-kupon-share error:', err);
    return res.status(500).json({ message: err.message });
  }
}
