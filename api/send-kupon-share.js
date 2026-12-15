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
    eventName,
    school,
    teamName,
    category,
    participants,
    participantCount,
    mentorName,
    mentorPhone,
    couponCode,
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

    const lines = records.map((r, i) => {
      const extra = [r.eventName, r.category, r.teamName, r.school].filter(Boolean).join(' · ');
      const codePart = r.couponCode ? ` | Kupon: ${r.couponCode}` : '';
      return `${i + 1}. ${r.fullName || '-'} | ${r.kindLabel || '-'} (${r.amount || 0} AZN) | Sifariş: ${r.orderNum || '-'}${codePart}${extra ? ` | ${extra}` : ''} | Tel: ${r.phone || '-'} | Tarix: ${r.date || '-'}`;
    });

    plainText = [
      noteText,
      '',
      ...lines,
      '',
      `Cəmi: ${records.length} müraciət · ${totalAmount} AZN`,
      'Evrika CRM'
    ].join('\n');

    const rowsHtml = records.map((r, i) => {
      const detailParts = [r.category, r.teamName ? `Komanda: ${r.teamName}` : '', r.school].filter(Boolean);
      const detailHtml = detailParts.length ? `<div style="font-size:11.5px;color:#475569;margin-top:2px;">${esc(detailParts.join(' · '))}</div>` : '';
      const couponHtml = r.couponCode ? `<div style="font-size:11px;color:#8B1A2B;font-weight:700;">${esc(r.couponCode)}</div>` : '';
      return `
      <tr style="border-bottom: 1px solid #e2e8f0; background: ${i % 2 === 0 ? '#ffffff' : '#f8fafc'};">
        <td style="padding: 9px 10px; font-size: 12.5px; color: #64748b;">${i + 1}</td>
        <td style="padding: 9px 10px; font-size: 13px; font-weight: 700; color: #0f172a;">${esc(r.fullName)}${detailHtml}</td>
        <td style="padding: 9px 10px; font-size: 12.5px;">${esc(r.kindLabel)}</td>
        <td style="padding: 9px 10px; font-size: 12.5px; font-weight: 700; color: #16a34a;">${esc(r.amount)} AZN</td>
        <td style="padding: 9px 10px; font-size: 12px; font-family: monospace;">${esc(r.orderNum)}${couponHtml}</td>
        <td style="padding: 9px 10px; font-size: 12.5px;">${esc(r.branchLabel)}</td>
        <td style="padding: 9px 10px; font-size: 12.5px;">${esc(r.phone)}</td>
        <td style="padding: 9px 10px; font-size: 12px; color: #64748b;">${esc(r.date)}</td>
      </tr>
    `;
    }).join('');

    htmlBody = `
      <div style="font-family: Arial, sans-serif; max-width: 880px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 14px; overflow: hidden; background: #ffffff;">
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
                  <th style="padding: 10px; font-size: 11px; color: #475569;">AD SOYAD / TƏDBİR</th>
                  <th style="padding: 10px; font-size: 11px; color: #475569;">NÖV</th>
                  <th style="padding: 10px; font-size: 11px; color: #475569;">MƏBLƏĞ</th>
                  <th style="padding: 10px; font-size: 11px; color: #475569;">SİFARİŞ / KUPON</th>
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

    const renderGroup = (title, pairs) => {
      const valid = pairs.filter(([, v]) => v !== undefined && v !== null && String(v).trim() !== '' && String(v).trim() !== '-');
      if (!valid.length) return '';
      return `
        <div style="margin-bottom: 14px;">
          <div style="font-size: 11px; font-weight: 800; color: #8B1A2B; text-transform: uppercase; letter-spacing: 1px; margin-bottom: 6px;">${esc(title)}</div>
          <table style="width: 100%; border-collapse: collapse; font-size: 13.5px; background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 10px;">
            ${valid.map(([k, v]) => `<tr style="border-bottom: 1px solid #e2e8f0;"><td style="padding: 8px 12px; color: #64748b; width: 42%;">${esc(k)}</td><td style="padding: 8px 12px; font-weight: bold; color: #0f172a;">${esc(v)}</td></tr>`).join('')}
          </table>
        </div>
      `;
    };

    const personalPairs = [
      ['Ad Soyad', fullName],
      ['Telefon', phone],
      ['E-mail', email]
    ];
    const eventPairs = [
      ['Tədbir', eventName],
      ['Filial', branchLabel],
      ['Məktəb', school],
      ['Komanda', teamName],
      ['Kateqoriya', category],
      ['İştirakçı sayı', participantCount],
      ['İştirakçılar', participants],
      ['Mentor', mentorName ? `${mentorName}${mentorPhone ? ' (' + mentorPhone + ')' : ''}` : '']
    ];
    const paymentPairs = [
      ['Kupon növü', kindLabel],
      ['Kupon kodu', couponCode],
      ['Ödəniş məbləği', `${amount || 0} AZN`],
      ['Sifariş №', orderNum],
      ['Tarix', date]
    ];

    plainText = [
      msgBody,
      '',
      '--- ŞƏXSİ VƏ ƏLAQƏ ---',
      ...personalPairs.filter(([, v]) => v && v !== '-').map(([k, v]) => `${k}: ${v}`),
      '',
      ...(eventPairs.some(([, v]) => v && v !== '-') ? ['--- TƏHSİL VƏ TƏDBİR ---', ...eventPairs.filter(([, v]) => v && v !== '-').map(([k, v]) => `${k}: ${v}`), ''] : []),
      '--- ÖDƏNİŞ VƏ KUPON ---',
      ...paymentPairs.filter(([, v]) => v && v !== '-').map(([k, v]) => `${k}: ${v}`),
      '',
      'Evrika CRM'
    ].join('\n');

    htmlBody = `
      <div style="font-family: Arial, sans-serif; max-width: 640px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 14px; overflow: hidden; background: #ffffff;">
        <div style="background: #8B1A2B; padding: 20px 24px; color: #ffffff;">
          <div style="font-size: 12px; opacity: 0.85;">Evrika Təhsil Ekosistemi · CRM Paylaşım</div>
          <h1 style="margin: 6px 0 0; font-size: 19px;">Kupon və Qeydiyyat Məlumatı</h1>
        </div>
        <div style="padding: 20px 24px; color: #1e293b;">
          <p style="font-size: 14px; line-height: 1.6; color: #334155; margin: 0 0 16px; white-space: pre-line;">${esc(msgBody)}</p>
          ${renderGroup('Şəxsi və Əlaqə Məlumatları', personalPairs)}
          ${renderGroup('Təhsil və Tədbir Məlumatları', eventPairs)}
          ${renderGroup('Ödəniş və Kupon Detalları', paymentPairs)}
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
