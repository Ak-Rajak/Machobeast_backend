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
  subject: `MachoBeast Nutrition - Your Email Verification Code (${otp})`,
  text: `Hello ${name || 'Athlete'},\n\nThank you for signing up with MachoBeast Nutrition.\n\nYour 6-digit email verification code is: ${otp}\n\nThis code is valid for 10 minutes. If you did not create an account on MachoBeast, you can safely ignore this message.\n\nBest regards,\nMachoBeast Nutrition Support`,
  html: `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; max-width: 520px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 10px; background: #ffffff; color: #1e293b;">
      <div style="padding: 20px 24px; border-bottom: 1px solid #e2e8f0;">
        <span style="font-weight: 800; font-size: 18px; color: #0f172a;">MachoBeast Nutrition</span>
      </div>
      <div style="padding: 24px;">
        <p style="margin-top: 0;">Hello <strong>${name || 'Athlete'}</strong>,</p>
        <p>Thank you for registering with MachoBeast Nutrition. Please enter the verification code below to confirm your email address:</p>
        <p style="font-size: 26px; font-weight: 800; letter-spacing: 5px; color: #0f172a; background: #f8fafc; border: 1px solid #cbd5e1; border-radius: 8px; padding: 14px; text-align: center; margin: 20px 0;">
          ${otp}
        </p>
        <p style="font-size: 13px; color: #475569;">This code will expire in <strong>10 minutes</strong>. If you did not request this, you can safely ignore this email.</p>
        <p style="font-size: 13px; color: #64748b; margin-bottom: 0;">Best regards,<br/>MachoBeast Nutrition Team</p>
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
