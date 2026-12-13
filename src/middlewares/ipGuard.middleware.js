import net from 'net';
import { ENV } from '../config/env.js';
import { ApiError } from '../utils/apiError.js';

// In-memory cache for IP reputation lookups (15 min TTL) and sliding-window rate limits
const ipReputationCache = new Map();
const rateLimitStore = new Map();

const IP_CACHE_TTL_MS = 15 * 60 * 1000;

const isPrivateOrLoopbackIp = (ip) => {
  if (!ip) return true;
  if (ip === '127.0.0.1' || ip === '::1') return true;
  if (ip.startsWith('10.') || ip.startsWith('192.168.') || ip.startsWith('169.254.')) return true;
  if (/^172\.(1[6-9]|2\d|3[0-1])\./.test(ip)) return true;
  if (ip.startsWith('fc') || ip.startsWith('fd') || ip.startsWith('fe80:')) return true;
  return false;
};

/**
 * Extract the real client IP safely behind Render/Vercel/Cloudflare proxies.
 */
export const getClientIp = (req) => {
  const cfIp = req.headers['cf-connecting-ip'];
  const realIp = req.headers['x-real-ip'];
  const forwarded = req.headers['x-forwarded-for'];

  let raw =
    (typeof cfIp === 'string' && cfIp.trim()) ||
    (typeof realIp === 'string' && realIp.trim()) ||
    (typeof forwarded === 'string' && forwarded.split(',')[0].trim()) ||
    req.ip ||
    req.socket?.remoteAddress ||
    '';

  if (raw.startsWith('::ffff:')) {
    raw = raw.slice(7);
  }
  return raw.trim();
};

/**
 * Verify client IP is syntactically valid and not an anonymous proxy / hosting bot IP.
 */
export const requireGenuineIp = async (req, res, next) => {
  try {
    const ip = getClientIp(req);

    if (!ip || !net.isIP(ip)) {
      return next(new ApiError(403, 'Access denied: A valid client IP address is required.'));
    }

    req.clientIp = ip;

    const isProd = ENV.NODE_ENV === 'production';

    // Reject spoofed/private IPs in production environments
    if (isProd && isPrivateOrLoopbackIp(ip)) {
      return next(new ApiError(403, 'Access denied: Invalid or private network IP detected.'));
    }

    // Skip external IP reputation lookup for local development loopback addresses
    if (isPrivateOrLoopbackIp(ip) || ENV.BLOCK_SUSPICIOUS_IP === 'false') {
      return next();
    }

    const now = Date.now();
    let rep = ipReputationCache.get(ip);

    if (!rep || now - rep.checkedAt > IP_CACHE_TTL_MS) {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 1800);
        const resp = await fetch(
          `http://ip-api.com/json/${encodeURIComponent(ip)}?fields=status,country,isp,proxy,hosting`,
          { signal: controller.signal }
        );
        clearTimeout(timer);

        if (resp.ok) {
          const info = await resp.json();
          if (info.status === 'success') {
            rep = {
              proxy: Boolean(info.proxy),
              hosting: Boolean(info.hosting),
              isp: info.isp || '',
              country: info.country || '',
              checkedAt: now
            };
            ipReputationCache.set(ip, rep);
          }
        }
      } catch {
        // Fail open if external IP lookup times out so legitimate users aren't blocked by third-party downtime
      }
    }

    if (rep && (rep.proxy || rep.hosting)) {
      return next(
        new ApiError(
          403,
          'Access denied: VPN, anonymous proxy, or datacenter/bot IP addresses are not permitted. Please connect from a genuine network.'
        )
      );
    }

    next();
  } catch (error) {
    next(error);
  }
};

/**
 * Simple sliding-window per-IP rate limiter for auth endpoints.
 */
export const createAuthRateLimiter = ({ keyPrefix, maxAttempts = 10, windowMs = 15 * 60 * 1000, message }) => {
  return (req, res, next) => {
    const ip = req.clientIp || getClientIp(req) || 'unknown';
    const key = `${keyPrefix}:${ip}`;
    const now = Date.now();

    const timestamps = (rateLimitStore.get(key) || []).filter((ts) => now - ts < windowMs);
    if (timestamps.length >= maxAttempts) {
      return next(
        new ApiError(
          429,
          message || 'Too many authentication attempts from this IP. Please wait 15 minutes and try again.'
        )
      );
    }

    timestamps.push(now);
    rateLimitStore.set(key, timestamps);
    next();
  };
};
