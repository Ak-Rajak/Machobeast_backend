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
 * Prefers HTTPS API (Brevo / Resend on port 443) so Render Free Tier works reliably,
 * and falls back to Nodemailer SMTP for local development or paid servers.
 */
export const sendOtpEmail = async ({ to, name, otp }) => {
  const sender = parseSender();
  const content = buildOtpEmailContent({ name, otp });

  // 1. HTTPS API providers (works on Render Free Tier where outbound SMTP ports 25/465/587 are blocked)
  if (ENV.BREVO_API_KEY) {
    return await sendViaBrevoHttp({ to, name, sender, content });
  }

  if (ENV.RESEND_API_KEY) {
    return await sendViaResendHttp({ to, sender, content });
  }

  // 2. Nodemailer SMTP fallback (local dev or paid servers)
  const transporter = getTransporter();

  if (!transporter) {
    if (ENV.NODE_ENV === 'production') {
      throw new ApiError(
        503,
        'Email verification service is not configured. Set BREVO_API_KEY (recommended for Render Free Tier) or SMTP credentials.'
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
        'SMTP connection timed out (Render Free Tier blocks outbound SMTP ports 465/587). Configure BREVO_API_KEY or RESEND_API_KEY over HTTPS instead.'
      );
    }
    throw err;
  }
};
