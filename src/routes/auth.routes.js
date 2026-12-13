import express from 'express';
import passport from '../config/passport.js';
import {
  registerUser,
  verifyEmailOtp,
  resendEmailOtp,
  loginUser,
  logoutUser,
  getMeProfile,
  updateDeliveryLocation,
  oAuthCallback
} from '../controllers/auth.controller.js';
import { protect } from '../middlewares/auth.middleware.js';
import { requireGenuineIp, createAuthRateLimiter } from '../middlewares/ipGuard.middleware.js';

const router = express.Router();

const registerLimiter = createAuthRateLimiter({
  keyPrefix: 'register',
  maxAttempts: 5,
  windowMs: 15 * 60 * 1000,
  message: 'Too many registration attempts from this IP. Please wait 15 minutes.'
});

const loginLimiter = createAuthRateLimiter({
  keyPrefix: 'login',
  maxAttempts: 12,
  windowMs: 15 * 60 * 1000,
  message: 'Too many login attempts from this IP. Please wait 15 minutes.'
});

const otpLimiter = createAuthRateLimiter({
  keyPrefix: 'otp',
  maxAttempts: 8,
  windowMs: 15 * 60 * 1000,
  message: 'Too many OTP verification attempts from this IP. Please wait 15 minutes.'
});

// ─── Local Auth (Genuine Email + OTP + Genuine IP) ────────────────────────────
router.post('/register', requireGenuineIp, registerLimiter, registerUser);
router.post('/verify-otp', requireGenuineIp, otpLimiter, verifyEmailOtp);
router.post('/resend-otp', requireGenuineIp, registerLimiter, resendEmailOtp);
router.post('/login', requireGenuineIp, loginLimiter, loginUser);
router.post('/logout', logoutUser);
router.get('/me', protect, getMeProfile);
router.put('/location', protect, updateDeliveryLocation);

// ─── Google OAuth ─────────────────────────────────────────────────────────────
router.get(
  '/google',
  requireGenuineIp,
  passport.authenticate('google', { scope: ['profile', 'email'], session: false })
);
router.get(
  '/google/callback',
  passport.authenticate('google', { session: false, failureRedirect: '/login?error=google_failed' }),
  oAuthCallback
);

// ─── Facebook OAuth ───────────────────────────────────────────────────────────
router.get(
  '/facebook',
  requireGenuineIp,
  passport.authenticate('facebook', { scope: ['email'], session: false })
);
router.get(
  '/facebook/callback',
  passport.authenticate('facebook', { session: false, failureRedirect: '/login?error=facebook_failed' }),
  oAuthCallback
);

export default router;
