import crypto from 'crypto';
import { User } from '../models/user.model.js';
import { generateToken } from '../utils/generateToken.js';
import { ApiError } from '../utils/apiError.js';
import { ApiResponse } from '../utils/apiResponse.js';
import { ENV } from '../config/env.js';
import { validateGenuineEmail, getCanonicalEmail } from '../utils/emailValidator.js';
import { sendOtpEmail } from '../utils/sendEmail.js';
import { getClientIp } from '../middlewares/ipGuard.middleware.js';

const WEAK_PASSWORDS = new Set(['123456', '12345678', 'password', 'qwerty', '111111', '000000']);

const hashOtp = (otp) => crypto.createHash('sha256').update(String(otp)).digest('hex');

const issueAndSendOtp = async (user) => {
  const otp = String(crypto.randomInt(100000, 1000000));
  user.otpHash = hashOtp(otp);
  user.otpExpires = new Date(Date.now() + 10 * 60 * 1000); // 10 minutes
  user.otpAttempts = 0;
  await user.save({ validateBeforeSave: false });
  await sendOtpEmail({ to: user.email, name: user.name, otp });
};

// Helper to infer Indian city from 6-digit postal code
export const inferCityFromPincode = (pincode) => {
  const pin = String(pincode || '').trim();
  if (pin.startsWith('11')) return 'New Delhi';
  if (pin.startsWith('12') || pin.startsWith('13')) return 'Gurugram';
  if (pin.startsWith('14') || pin.startsWith('15') || pin.startsWith('16')) return 'Chandigarh';
  if (pin.startsWith('20')) return 'Noida';
  if (pin.startsWith('22')) return 'Lucknow';
  if (pin.startsWith('30')) return 'Jaipur';
  if (pin.startsWith('38')) return 'Ahmedabad';
  if (pin.startsWith('40')) return 'Mumbai';
  if (pin.startsWith('41')) return 'Pune';
  if (pin.startsWith('45')) return 'Indore';
  if (pin.startsWith('50')) return 'Hyderabad';
  if (pin.startsWith('56')) return 'Bengaluru';
  if (pin.startsWith('60')) return 'Chennai';
  if (pin.startsWith('68')) return 'Kochi';
  if (pin.startsWith('70')) return 'Kolkata';
  if (pin.startsWith('80')) return 'Patna';
  return 'India';
};

// Helper to set auth cookie + respond
const sendTokenResponse = (user, statusCode, res, message) => {
  const token = generateToken(user._id, user.role);

  res.cookie('token', token, {
    httpOnly: true,
    secure: ENV.NODE_ENV === 'production',
    sameSite: ENV.NODE_ENV === 'production' ? 'none' : 'lax',
    maxAge: 7 * 24 * 60 * 60 * 1000 // 7 days
  });

  return res.status(statusCode).json(
    new ApiResponse(
      statusCode,
      {
        user: {
          _id: user._id,
          name: user.name,
          email: user.email,
          role: user.role,
          phone: user.phone,
          avatar: user.avatar,
          provider: user.provider,
          deliveryPincode: user.deliveryPincode || '400001',
          deliveryCity: user.deliveryCity || 'Mumbai',
          isVerified: user.isVerified
        },
        token
      },
      message
    )
  );
};

// @desc    Register a new user (requires genuine email + OTP verification + genuine IP)
// @route   POST /api/v1/auth/register
// @access  Public
export const registerUser = async (req, res, next) => {
  try {
    const { name, email, password, phone, website } = req.body;

    // Bot honeypot trap
    if (website && String(website).trim().length > 0) {
      return next(new ApiError(400, 'Automated registration rejected.'));
    }

    if (!name || !email || !password) {
      return next(new ApiError(400, 'Please provide name, email, and password'));
    }

    if (String(name).trim().length < 2) {
      return next(new ApiError(400, 'Please provide your real full name'));
    }

    if (String(password).length < 6 || WEAK_PASSWORDS.has(String(password).toLowerCase())) {
      return next(new ApiError(400, 'Please choose a stronger password (at least 6 characters, avoid common patterns)'));
    }

    if (phone) {
      const digits = String(phone).replace(/\D/g, '');
      if (digits.length < 10 || digits.length > 15) {
        return next(new ApiError(400, 'Please enter a valid 10-digit mobile number'));
      }
    }

    // Check disposable email, Gmail rules, and active DNS MX servers
    const emailCheck = await validateGenuineEmail(email);
    if (!emailCheck.valid) {
      return next(new ApiError(400, emailCheck.reason));
    }

    const clientIp = req.clientIp || getClientIp(req);

    // Check both exact email and canonical Gmail alias
    const existing = await User.findOne({
      $or: [
        { email: emailCheck.email },
        { canonicalEmail: emailCheck.canonicalEmail }
      ]
    });

    if (existing) {
      if (existing.isVerified) {
        return next(new ApiError(400, 'An account with this email already exists. Please sign in.'));
      }

      // Unverified previous attempt -> update password/name and send a fresh OTP
      existing.name = String(name).trim();
      existing.phone = phone || existing.phone;
      existing.password = password;
      existing.registrationIp = existing.registrationIp || clientIp;
      await issueAndSendOtp(existing);

      return res.status(200).json(
        new ApiResponse(
          200,
          {
            requiresVerification: true,
            email: existing.email
          },
          'Verification code sent! Enter the 6-digit OTP sent to your email to activate your account.'
        )
      );
    }

    // Always register new accounts as normal 'user' (admin roles are set manually in MongoDB)
    const user = await User.create({
      name: String(name).trim(),
      email: emailCheck.email,
      canonicalEmail: emailCheck.canonicalEmail,
      password,
      phone: phone || '',
      role: 'user',
      provider: 'local',
      isVerified: false,
      registrationIp: clientIp,
      avatar: `https://ui-avatars.com/api/?background=f59e0b&color=000&bold=true&name=${encodeURIComponent(String(name).trim())}`
    });

    try {
      await issueAndSendOtp(user);
    } catch (mailError) {
      await User.deleteOne({ _id: user._id });
      return next(mailError);
    }

    return res.status(201).json(
      new ApiResponse(
        201,
        {
          requiresVerification: true,
          email: user.email
        },
        'Verification OTP sent to your email. Please verify to complete registration.'
      )
    );
  } catch (error) {
    next(error);
  }
};

// @desc    Verify 6-digit email OTP and issue login JWT
// @route   POST /api/v1/auth/verify-otp
// @access  Public
export const verifyEmailOtp = async (req, res, next) => {
  try {
    const { email, otp } = req.body;

    if (!email || !otp) {
      return next(new ApiError(400, 'Email and 6-digit OTP are required'));
    }

    const user = await User.findOne({ email: String(email).trim().toLowerCase() }).select(
      '+otpHash +otpExpires +otpAttempts'
    );

    if (!user) {
      return next(new ApiError(404, 'No account found with this email'));
    }

    if (user.isVerified) {
      return sendTokenResponse(user, 200, res, 'Account already verified. Logged in!');
    }

    if (!user.otpHash || !user.otpExpires || user.otpExpires.getTime() < Date.now()) {
      return next(new ApiError(400, 'OTP has expired. Please click Resend OTP to receive a new code.'));
    }

    if ((user.otpAttempts || 0) >= 5) {
      user.otpHash = undefined;
      user.otpExpires = undefined;
      await user.save({ validateBeforeSave: false });
      return next(new ApiError(400, 'Too many wrong OTP attempts. Please request a new OTP.'));
    }

    const submittedHash = hashOtp(String(otp).trim());
    if (submittedHash !== user.otpHash) {
      user.otpAttempts = (user.otpAttempts || 0) + 1;
      await user.save({ validateBeforeSave: false });
      return next(new ApiError(400, 'Invalid OTP code. Please check your email and try again.'));
    }

    user.isVerified = true;
    user.otpHash = undefined;
    user.otpExpires = undefined;
    user.otpAttempts = 0;
    user.lastLoginIp = req.clientIp || getClientIp(req);
    user.lastLoginAt = new Date();
    await user.save({ validateBeforeSave: false });

    return sendTokenResponse(user, 200, res, 'Email verified successfully! Welcome to MachoBeast.');
  } catch (error) {
    next(error);
  }
};

// @desc    Resend 6-digit verification OTP to unverified user
// @route   POST /api/v1/auth/resend-otp
// @access  Public
export const resendEmailOtp = async (req, res, next) => {
  try {
    const { email } = req.body;
    if (!email) {
      return next(new ApiError(400, 'Email address is required'));
    }

    const user = await User.findOne({ email: String(email).trim().toLowerCase() });
    if (!user) {
      return next(new ApiError(404, 'No account found with this email'));
    }

    if (user.isVerified) {
      return res.status(200).json(new ApiResponse(200, { alreadyVerified: true }, 'Email is already verified. You can sign in.'));
    }

    await issueAndSendOtp(user);

    return res.status(200).json(
      new ApiResponse(200, { email: user.email }, 'A fresh 6-digit verification OTP has been sent to your email.')
    );
  } catch (error) {
    next(error);
  }
};

// @desc    Login user (blocks unverified/fake emails and logs genuine IP)
// @route   POST /api/v1/auth/login
// @access  Public
export const loginUser = async (req, res, next) => {
  try {
    const { email, password, website } = req.body;

    // Bot honeypot trap
    if (website && String(website).trim().length > 0) {
      return next(new ApiError(400, 'Automated login rejected.'));
    }

    if (!email || !password) {
      return next(new ApiError(400, 'Please provide email and password'));
    }

    const user = await User.findOne({ email: String(email).trim().toLowerCase() }).select('+password');

    if (!user) {
      return next(new ApiError(401, 'Invalid email or password'));
    }

    // OAuth users trying to log in with password
    if (user.provider !== 'local' && !user.password) {
      return next(
        new ApiError(400, `This account uses ${user.provider} sign-in. Please use that method.`)
      );
    }

    if (!(await user.matchPassword(password))) {
      return next(new ApiError(401, 'Invalid email or password'));
    }

    // Block unverified local emails (fake / unconfirmed accounts cannot sign in)
    if (user.provider === 'local' && !user.isVerified) {
      await issueAndSendOtp(user);
      return res.status(403).json({
        success: false,
        requiresVerification: true,
        email: user.email,
        message: 'Email not verified yet. A 6-digit OTP has been sent to your email address.'
      });
    }

    user.lastLoginIp = req.clientIp || getClientIp(req);
    user.lastLoginAt = new Date();
    if (!user.canonicalEmail) {
      user.canonicalEmail = getCanonicalEmail(user.email);
    }
    await user.save({ validateBeforeSave: false });

    return sendTokenResponse(user, 200, res, 'Logged in successfully');
  } catch (error) {
    next(error);
  }
};

// @desc    Logout user / clear cookie
// @route   POST /api/v1/auth/logout
// @access  Public
export const logoutUser = async (req, res, next) => {
  try {
    res.cookie('token', '', {
      httpOnly: true,
      expires: new Date(0)
    });

    return res.status(200).json(new ApiResponse(200, null, 'Logged out successfully'));
  } catch (error) {
    next(error);
  }
};

// @desc    Get current logged in user profile
// @route   GET /api/v1/auth/me
// @access  Private
export const getMeProfile = async (req, res, next) => {
  try {
    const user = await User.findById(req.user._id);
    return res.status(200).json(new ApiResponse(200, user, 'User profile fetched'));
  } catch (error) {
    next(error);
  }
};

// @desc    Update current user's delivery location / pincode
// @route   PUT /api/v1/auth/location
// @access  Private
export const updateDeliveryLocation = async (req, res, next) => {
  try {
    const { pincode, city } = req.body;
    if (!pincode) {
      return next(new ApiError(400, 'Pincode is required'));
    }

    const cleanPin = String(pincode).trim();
    const resolvedCity = city ? String(city).trim() : inferCityFromPincode(cleanPin);

    const user = await User.findById(req.user._id);
    if (!user) {
      return next(new ApiError(404, 'User not found'));
    }

    user.deliveryPincode = cleanPin;
    user.deliveryCity = resolvedCity;
    await user.save();

    return res.status(200).json(
      new ApiResponse(
        200,
        {
          deliveryPincode: user.deliveryPincode,
          deliveryCity: user.deliveryCity
        },
        'Delivery location updated in database successfully'
      )
    );
  } catch (error) {
    next(error);
  }
};

// @desc    Handle OAuth callback — issue JWT and redirect to frontend
// @route   GET /api/v1/auth/google/callback  (called by Passport internally)
// @access  Internal
export const oAuthCallback = async (req, res) => {
  try {
    const user = req.user;
    if (!user) {
      return res.redirect(`${ENV.CLIENT_URL}/login?error=oauth_failed`);
    }

    user.lastLoginIp = req.clientIp || getClientIp(req);
    user.lastLoginAt = new Date();
    if (!user.canonicalEmail && user.email) {
      user.canonicalEmail = getCanonicalEmail(user.email);
    }
    await user.save({ validateBeforeSave: false });

    const token = generateToken(user._id, user.role);

    // Redirect to frontend with token + user info in query params
    const userData = encodeURIComponent(
      JSON.stringify({
        _id: user._id,
        name: user.name,
        email: user.email,
        role: user.role,
        phone: user.phone,
        avatar: user.avatar,
        provider: user.provider,
        deliveryPincode: user.deliveryPincode || '400001',
        deliveryCity: user.deliveryCity || 'Mumbai',
        isVerified: user.isVerified
      })
    );

    res.redirect(`${ENV.CLIENT_URL}/oauth-callback?token=${token}&user=${userData}`);
  } catch (error) {
    res.redirect(`${ENV.CLIENT_URL}/login?error=oauth_failed`);
  }
};
