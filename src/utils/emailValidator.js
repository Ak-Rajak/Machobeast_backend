import dns from 'dns/promises';

// Known disposable / temporary email domains to block fake signups
const DISPOSABLE_DOMAINS = new Set([
  '10minutemail.com',
  '10minutemail.net',
  '20minutemail.com',
  '33mail.com',
  'anonaddy.me',
  'burnermail.io',
  'byom.de',
  'crazymailing.com',
  'discard.email',
  'dispostable.com',
  'dodgeit.com',
  'e4ward.com',
  'emailondeck.com',
  'fakeinbox.com',
  'fakemail.net',
  'filzmail.com',
  'getairmail.com',
  'getnada.com',
  'grr.la',
  'guerrillamail.biz',
  'guerrillamail.com',
  'guerrillamail.de',
  'guerrillamail.info',
  'guerrillamail.net',
  'guerrillamail.org',
  'harakirimail.com',
  'inboxalias.com',
  'incognitomail.org',
  'jetable.org',
  'kasmail.com',
  'mailcatch.com',
  'maildrop.cc',
  'mailexpire.com',
  'mailforspam.com',
  'mailinator.com',
  'mailinator.net',
  'mailnesia.com',
  'mailnull.com',
  'mintemail.com',
  'moakt.com',
  'mohmal.com',
  'mytemp.email',
  'nada.email',
  'nowmymail.com',
  'owlpic.com',
  'pokemail.net',
  'proxymail.eu',
  'rcpt.at',
  'sharklasers.com',
  'spam4.me',
  'spambox.us',
  'spamgourmet.com',
  'temp-mail.io',
  'temp-mail.org',
  'tempail.com',
  'tempinbox.com',
  'tempmail.com',
  'tempmail.net',
  'tempmailo.com',
  'temporary-mail.net',
  'throwawaymail.com',
  'trashmail.com',
  'trashmail.me',
  'trashmail.net',
  'wegwerfmail.de',
  'yopmail.com',
  'yopmail.fr',
  'yopmail.net'
]);

// Common typo domains for popular providers
const TYPO_DOMAINS = new Set([
  'gamil.com',
  'gmial.com',
  'gnail.com',
  'gmai.com',
  'gmail.co',
  'gmail.con',
  'gmail.om',
  'yaho.com',
  'yahooo.com',
  'hotmal.com',
  'outlok.com'
]);

/**
 * Normalize an email to detect duplicate Gmail dot/plus aliases.
 */
export const getCanonicalEmail = (rawEmail = '') => {
  const clean = String(rawEmail).trim().toLowerCase();
  const parts = clean.split('@');
  if (parts.length !== 2) return clean;
  let [local, domain] = parts;
  if (domain === 'googlemail.com') domain = 'gmail.com';
  if (domain === 'gmail.com') {
    local = local.split('+')[0].replace(/\./g, '');
  }
  return `${local}@${domain}`;
};

/**
 * Validate format, block disposable/fake domains, enforce Gmail username rules,
 * and verify the domain has live DNS MX mail servers.
 */
export const validateGenuineEmail = async (rawEmail) => {
  const email = String(rawEmail || '').trim().toLowerCase();

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
    return { valid: false, reason: 'Please enter a valid email address.' };
  }

  const [localPart, domain] = email.split('@');

  if (!localPart || !domain || localPart.length > 64 || domain.length > 253) {
    return { valid: false, reason: 'Invalid email address length.' };
  }

  if (TYPO_DOMAINS.has(domain)) {
    return { valid: false, reason: `Did you mean a valid domain? "${domain}" appears misspelled.` };
  }

  if (DISPOSABLE_DOMAINS.has(domain)) {
    return { valid: false, reason: 'Temporary or disposable email addresses are not allowed. Please use your genuine email.' };
  }

  // Enforce official Gmail local-part rules (6-30 chars excluding dots, no '+spam' aliases for fake multi-signup)
  if (domain === 'gmail.com' || domain === 'googlemail.com') {
    if (localPart.includes('+')) {
      return { valid: false, reason: 'Gmail "+" aliases are not allowed. Please use your primary Gmail address.' };
    }
    if (localPart.startsWith('.') || localPart.endsWith('.') || localPart.includes('..')) {
      return { valid: false, reason: 'Invalid Gmail username format.' };
    }
    if (!/^[a-z0-9.]+$/.test(localPart)) {
      return { valid: false, reason: 'Gmail addresses may only contain letters, numbers, and periods.' };
    }
    const stripped = localPart.replace(/\./g, '');
    if (stripped.length < 6 || stripped.length > 30) {
      return { valid: false, reason: 'Genuine Gmail usernames must be between 6 and 30 characters.' };
    }
  }

  // Verify domain has active MX DNS records to receive email
  try {
    const mxRecords = await Promise.race([
      dns.resolveMx(domain),
      new Promise((_, reject) => setTimeout(() => reject(new Error('DNS_TIMEOUT')), 2500))
    ]);
    if (!Array.isArray(mxRecords) || mxRecords.length === 0) {
      return { valid: false, reason: `The email domain "${domain}" cannot receive emails.` };
    }
  } catch (err) {
    if (err.message !== 'DNS_TIMEOUT') {
      return { valid: false, reason: `The email domain "${domain}" is invalid or unreachable.` };
    }
  }

  return {
    valid: true,
    email,
    canonicalEmail: getCanonicalEmail(email)
  };
};
