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

/**
 * Send 6-digit OTP verification email using nodemailer.
 * Requires SMTP_USER + SMTP_PASS in production so fake emails cannot verify.
 */
export const sendOtpEmail = async ({ to, name, otp }) => {
  const transporter = getTransporter();

  if (!transporter) {
    if (ENV.NODE_ENV === 'production') {
      throw new ApiError(
        503,
        'Email verification service is not configured on the server. Set SMTP_USER and SMTP_PASS in environment variables.'
      );
    }
    console.warn(
      `\n[MachoBeast Auth DEV OTP] SMTP not configured. Verification OTP for ${to}: ${otp} (expires in 10 mins)\n`
    );
    return { delivered: false, devLogged: true };
  }

  const rawFrom = (ENV.SMTP_FROM || '').trim();
  const fromAddress =
    rawFrom && rawFrom.includes('@') && (rawFrom.includes('<') || !rawFrom.includes(' '))
      ? rawFrom
      : `MachoBeast Nutrition <${ENV.SMTP_USER}>`;

  await transporter.sendMail({
    from: fromAddress,
    to,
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

  return { delivered: true, devLogged: false };
};
