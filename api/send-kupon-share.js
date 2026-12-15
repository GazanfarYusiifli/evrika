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
    email,
    date,
    customSubject,
    customMessage,
    groupLabel,
    records
  } = req.body || {};

  const targetEmails = String(toEmail || '')
    .split(',')
    .map((e) => e.trim())
    .filter((e) => e.includes('@'));

  if (targetEmails.length === 0) {
    return res.status(400).json({ message: 'Düzgün e-mail ünvanı daxil edin.' });
  }

  const senderEmail = process.env.EMAIL_USER || 'yusifliqezenfer90@gmail.com';
  const transporter = nodemailer.createTransport({
    service: 'gmail',
    auth: {
      user: senderEmail,
      pass: process.env.EMAIL_PASS || ''
    }
  });

  const esc = (v) => String(v ?? '-')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

  const isBulk = Array.isArray(records) && records.length > 0;

  let subject;
  let plainText;
  let htmlBody;

  if (isBulk) {
    const totalAmount = records.reduce((s, r) => s + (parseFloat(r.amount) || 0), 0);
    subject = (customSubject && String(customSubject).trim())
      ? String(customSubject).trim()
      : `Evrika CRM — ${groupLabel || 'Kupon Alanlar'} (${records.length} müraciət)`;

    const noteText = (customMessage && String(customMessage).trim())
      ? String(customMessage).trim()
      : `Salam, Evrika CRM üzərindən "${groupLabel || 'Kupon Alanlar'}" siyahısı (${records.length} müraciət, cəmi ${totalAmount} AZN) sizinlə paylaşılır.`;

    const lines = records.map((r, i) =>
      `${i + 1}. ${r.fullName || '-'} | ${r.kindLabel || '-'} (${r.amount || 0} AZN) | Sifariş: ${r.orderNum || '-'} | Filial: ${r.branchLabel || '-'} | Tel: ${r.phone || '-'} | Tarix: ${r.date || '-'}`
    );

    plainText = [
      noteText,
      '',
      ...lines,
      '',
      `Cəmi: ${records.length} müraciət · ${totalAmount} AZN`,
      'Evrika CRM'
    ].join('\n');

    const rowsHtml = records.map((r, i) => `
      <tr style="border-bottom: 1px solid #e2e8f0; background: ${i % 2 === 0 ? '#ffffff' : '#f8fafc'};">
        <td style="padding: 9px 10px; font-size: 12.5px; color: #64748b;">${i + 1}</td>
        <td style="padding: 9px 10px; font-size: 13px; font-weight: 700; color: #0f172a;">${esc(r.fullName)}</td>
        <td style="padding: 9px 10px; font-size: 12.5px;">${esc(r.kindLabel)}</td>
        <td style="padding: 9px 10px; font-size: 12.5px; font-weight: 700; color: #16a34a;">${esc(r.amount)} AZN</td>
        <td style="padding: 9px 10px; font-size: 12px; font-family: monospace;">${esc(r.orderNum)}</td>
        <td style="padding: 9px 10px; font-size: 12.5px;">${esc(r.branchLabel)}</td>
        <td style="padding: 9px 10px; font-size: 12.5px;">${esc(r.phone)}</td>
        <td style="padding: 9px 10px; font-size: 12px; color: #64748b;">${esc(r.date)}</td>
      </tr>
    `).join('');

    htmlBody = `
      <div style="font-family: Arial, sans-serif; max-width: 820px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 14px; overflow: hidden; background: #ffffff;">
        <div style="background: #8B1A2B; padding: 20px 24px; color: #ffffff;">
          <div style="font-size: 12px; opacity: 0.85;">Evrika Təhsil Ekosistemi · CRM Paylaşım</div>
          <h1 style="margin: 6px 0 0; font-size: 19px;">${esc(groupLabel || 'Kupon Alanlar')} (${records.length} müraciət · ${totalAmount} AZN)</h1>
        </div>
        <div style="padding: 20px 24px; color: #1e293b;">
          <p style="font-size: 14px; line-height: 1.6; color: #334155; margin: 0 0 16px; white-space: pre-line;">${esc(noteText)}</p>
          <div style="overflow-x: auto;">
            <table style="width: 100%; border-collapse: collapse; border: 1px solid #e2e8f0; border-radius: 8px;">
              <thead>
                <tr style="background: #f1f5f9; text-align: left;">
                  <th style="padding: 10px; font-size: 11px; color: #475569;">#</th>
                  <th style="padding: 10px; font-size: 11px; color: #475569;">AD SOYAD</th>
                  <th style="padding: 10px; font-size: 11px; color: #475569;">NÖV</th>
                  <th style="padding: 10px; font-size: 11px; color: #475569;">MƏBLƏĞ</th>
                  <th style="padding: 10px; font-size: 11px; color: #475569;">SİFARİŞ №</th>
                  <th style="padding: 10px; font-size: 11px; color: #475569;">FİLİAL</th>
                  <th style="padding: 10px; font-size: 11px; color: #475569;">ƏLAQƏ</th>
                  <th style="padding: 10px; font-size: 11px; color: #475569;">TARİX</th>
                </tr>
              </thead>
              <tbody>${rowsHtml}</tbody>
            </table>
          </div>
        </div>
        <div style="background: #f1f5f9; padding: 12px; text-align: center; font-size: 12px; color: #64748b;">
          © 2026 Evrika Liseyi · Bakı, Azərbaycan
        </div>
      </div>
    `;
  } else {
    subject = (customSubject && String(customSubject).trim())
      ? String(customSubject).trim()
      : `Evrika CRM — Kupon Məlumatı: ${fullName || ''} (${orderNum || ''})`;

    const msgBody = (customMessage && String(customMessage).trim())
      ? String(customMessage).trim()
      : `Salam, Evrika CRM üzərindən ${fullName || '-'} adlı müraciətçinin kupon məlumatları sizinlə paylaşılır.`;

    plainText = [
      msgBody,
      '',
      `Kart sahibi / Ad: ${fullName || '-'}`,
      `Kupon növü: ${kindLabel || '-'}`,
      `Məbləğ: ${amount || 0} AZN`,
      `Sifariş №: ${orderNum || '-'}`,
      `Filial: ${branchLabel || '-'}`,
      `Telefon: ${phone || '-'}`,
      `E-mail: ${email || '-'}`,
      `Tarix: ${date || '-'}`,
      '',
      'Evrika CRM'
    ].join('\n');

    htmlBody = `
      <div style="font-family: Arial, sans-serif; max-width: 620px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 14px; overflow: hidden; background: #ffffff;">
        <div style="background: #8B1A2B; padding: 20px 24px; color: #ffffff;">
          <div style="font-size: 12px; opacity: 0.85;">Evrika Təhsil Ekosistemi · CRM Paylaşım</div>
          <h1 style="margin: 6px 0 0; font-size: 19px;">Kupon və Ödəniş Məlumatı</h1>
        </div>
        <div style="padding: 22px 24px; color: #1e293b;">
          <p style="font-size: 14.5px; line-height: 1.6; color: #334155; margin: 0 0 16px; white-space: pre-line;">${esc(msgBody)}</p>
          <table style="width: 100%; border-collapse: collapse; font-size: 14px; background: #f8fafc; border-radius: 10px;">
            <tr><td style="padding: 10px 14px; color: #64748b; width: 42%;">Ad / Kart sahibi:</td><td style="padding: 10px 14px; font-weight: bold;">${esc(fullName)}</td></tr>
            <tr><td style="padding: 10px 14px; color: #64748b;">Kupon növü:</td><td style="padding: 10px 14px; font-weight: bold;">${esc(kindLabel)}</td></tr>
            <tr><td style="padding: 10px 14px; color: #64748b;">Məbləğ:</td><td style="padding: 10px 14px; font-weight: bold;">${esc(amount)} AZN</td></tr>
            <tr><td style="padding: 10px 14px; color: #64748b;">Sifariş №:</td><td style="padding: 10px 14px; font-weight: bold;">${esc(orderNum)}</td></tr>
            <tr><td style="padding: 10px 14px; color: #64748b;">Filial:</td><td style="padding: 10px 14px; font-weight: bold;">${esc(branchLabel)}</td></tr>
            <tr><td style="padding: 10px 14px; color: #64748b;">Telefon:</td><td style="padding: 10px 14px; font-weight: bold;">${esc(phone)}</td></tr>
            <tr><td style="padding: 10px 14px; color: #64748b;">E-mail:</td><td style="padding: 10px 14px; font-weight: bold;">${esc(email)}</td></tr>
            <tr><td style="padding: 10px 14px; color: #64748b;">Tarix:</td><td style="padding: 10px 14px; font-weight: bold;">${esc(date)}</td></tr>
          </table>
        </div>
        <div style="background: #f1f5f9; padding: 12px; text-align: center; font-size: 12px; color: #64748b;">
          © 2026 Evrika Liseyi · Bakı, Azərbaycan
        </div>
      </div>
    `;
  }

  const mailOptions = {
    from: `"Evrika Liseyi CRM" <${senderEmail}>`,
    replyTo: senderEmail,
    to: targetEmails.join(', '),
    subject,
    text: plainText,
    html: htmlBody
  };

  try {
    await transporter.sendMail(mailOptions);
    return res.status(200).json({ success: true, sentTo: targetEmails });
  } catch (err) {
    console.error('send-kupon-share error:', err);
    return res.status(500).json({ message: err.message });
  }
}
