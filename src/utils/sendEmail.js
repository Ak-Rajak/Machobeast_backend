import nodemailer from 'nodemailer';
import { ENV } from '../config/env.js';
import { ApiError } from './apiError.js';

let cachedTransporter = null;

const getTransporter = () => {
  if (cachedTransporter) return cachedTransporter;
  if (!ENV.SMTP_USER || !ENV.SMTP_PASS) return null;

  cachedTransporter = nodemailer.createTransport({
    host: ENV.SMTP_HOST || 'smtp.gmail.com',
    port: Number(ENV.SMTP_PORT) || 587,
    secure: Number(ENV.SMTP_PORT) === 465,
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 15000,
    auth: {
      user: ENV.SMTP_USER,
      pass: ENV.SMTP_PASS
    }
  });

  return cachedTransporter;
};

const parseSender = () => {
  const rawFrom = (ENV.SMTP_FROM || '').trim();
  const match = rawFrom.match(/^"?([^"<]+?)"?\s*<([^>]+)>$/);
  if (match) {
    return { name: match[1].trim(), email: match[2].trim(), formatted: `${match[1].trim()} <${match[2].trim()}>` };
  }
  const emailOnly = rawFrom.includes('@') && !rawFrom.includes(' ') ? rawFrom : ENV.SMTP_USER;
  return {
    name: 'MachoBeast Nutrition',
    email: emailOnly,
    formatted: `MachoBeast Nutrition <${emailOnly}>`
  };
};

const buildOtpEmailContent = ({ name, otp }) => ({
  subject: `${otp} is your MachoBeast verification code`,
  text: `Hi ${name || 'Athlete'},\n\nYour MachoBeast verification code is: ${otp}\nThis code expires in 10 minutes.\n\nIf you did not request this, please ignore this email.`,
  html: `
    <div style="font-family: Arial, sans-serif; max-width: 520px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 12px; overflow: hidden;">
      <div style="background: #0f172a; color: #fbbf24; padding: 20px 24px; font-weight: 900; font-size: 20px;">
        MACHOBEAST NUTRITION
      </div>
      <div style="padding: 24px; color: #1e293b; background: #ffffff;">
        <p style="margin-top: 0;">Hi <strong>${name || 'Athlete'}</strong>,</p>
        <p>Use the 6-digit verification code below to verify your email address and activate your MachoBeast account:</p>
        <div style="background: #fef3c7; border: 1px solid #f59e0b; border-radius: 10px; text-align: center; padding: 16px; margin: 20px 0; font-size: 28px; font-weight: 900; letter-spacing: 6px; color: #0f172a;">
          ${otp}
        </div>
        <p style="font-size: 13px; color: #64748b;">This code expires in <strong>10 minutes</strong>. Do not share it with anyone.</p>
      </div>
    </div>
  `
});

const sendViaAppsScriptWebhook = async ({ to, name, sender, content }) => {
  const webhookUrl = (ENV.EMAIL_WEBHOOK_URL || '').trim();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);

  try {
    const res = await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      redirect: 'follow',
      signal: controller.signal,
      body: JSON.stringify({
        secret: (ENV.EMAIL_WEBHOOK_SECRET || '').trim(),
        to,
        name: name || 'Athlete',
        senderName: sender.name || 'MachoBeast Nutrition',
        subject: content.subject,
        text: content.text,
        html: content.html
      })
    });

    const rawText = await res.text();
    let parsed = null;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      parsed = null;
    }

    if (!res.ok || (parsed && parsed.success === false)) {
      throw new ApiError(502, `Email Webhook error: ${parsed?.message || res.statusText || 'Failed to send email'}`);
    }

    return { delivered: true, provider: 'google-apps-script', devLogged: false };
  } catch (err) {
    if (err.name === 'AbortError') {
      throw new ApiError(504, 'Email Webhook timed out while contacting Google Apps Script.');
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
};

const sendViaBrevoHttp = async ({ to, name, sender, content }) => {
  const apiKey = (ENV.BREVO_API_KEY || '').trim();
  if (apiKey.startsWith('xsmtpsib-')) {
    throw new ApiError(
      502,
      'Invalid BREVO_API_KEY: xsmtpsib-... is an SMTP key. In Brevo, open SMTP & API -> API Keys tab and generate an API key starting with xkeysib-...'
    );
  }

  const res = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: {
      accept: 'application/json',
      'api-key': apiKey,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      sender: { name: sender.name, email: sender.email },
      to: [{ email: to, name: name || 'Athlete' }],
      subject: content.subject,
      htmlContent: content.html,
      textContent: content.text
    })
  });

  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    throw new ApiError(502, `Email API error: ${errBody.message || res.statusText}`);
  }
  return { delivered: true, provider: 'brevo-http', devLogged: false };
};

const sendViaResendHttp = async ({ to, sender, content }) => {
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${ENV.RESEND_API_KEY}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      from: sender.formatted,
      to: [to],
      subject: content.subject,
      html: content.html,
      text: content.text
    })
  });

  if (!res.ok) {
    const errBody = await res.json().catch(() => ({}));
    throw new ApiError(502, `Resend API error: ${errBody.message || res.statusText}`);
  }
  return { delivered: true, provider: 'resend-http', devLogged: false };
};

/**
 * Send 6-digit OTP verification email.
 * Priority: Google Apps Script Webhook (HTTPS 443) -> Brevo / Resend (HTTPS 443) -> Nodemailer SMTP.
 */
export const sendOtpEmail = async ({ to, name, otp }) => {
  const sender = parseSender();
  const content = buildOtpEmailContent({ name, otp });

  // 1. Google Apps Script HTTPS Web App (100% free Gmail delivery over port 443)
  if ((ENV.EMAIL_WEBHOOK_URL || '').trim()) {
    return await sendViaAppsScriptWebhook({ to, name, sender, content });
  }

  // 2. Brevo / Resend HTTPS APIs
  if ((ENV.BREVO_API_KEY || '').trim()) {
    return await sendViaBrevoHttp({ to, name, sender, content });
  }

  if ((ENV.RESEND_API_KEY || '').trim()) {
    return await sendViaResendHttp({ to, sender, content });
  }

  // 3. Nodemailer SMTP fallback (local dev or paid servers)
  const transporter = getTransporter();

  if (!transporter) {
    if (ENV.NODE_ENV === 'production') {
      throw new ApiError(
        503,
        'Email verification service is not configured. Set EMAIL_WEBHOOK_URL (Google Apps Script) or BREVO_API_KEY.'
      );
    }
    console.warn(
      `\n[MachoBeast Auth DEV OTP] Email provider not configured. Verification OTP for ${to}: ${otp} (expires in 10 mins)\n`
    );
    return { delivered: false, devLogged: true };
  }

  try {
    await transporter.sendMail({
      from: sender.formatted,
      to,
      subject: content.subject,
      text: content.text,
      html: content.html
    });
    return { delivered: true, provider: 'smtp', devLogged: false };
  } catch (err) {
    const msg = String(err?.message || '');
    if (msg.toLowerCase().includes('timeout') || err?.code === 'ETIMEDOUT' || err?.code === 'ESOCKET') {
      throw new ApiError(
        503,
        'SMTP connection timed out (Render Free Tier blocks outbound SMTP ports 465/587). Configure EMAIL_WEBHOOK_URL (Google Apps Script) instead.'
      );
    }
    throw err;
  }
};
