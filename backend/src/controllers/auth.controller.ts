import { Request, Response, NextFunction } from 'express';
import bcrypt from 'bcryptjs';
import { CookieOptions } from 'express';
import { User, IUser } from '../models/User';
import { env } from '../config/env';
import { generateTokens, verifyRefreshToken } from '../utils/token';
import { logger } from '../utils/logger';

const DUPLICATE_EMAIL_MESSAGE = 'An account with this email already exists. Please sign in instead.';
const INVALID_CREDENTIALS_MESSAGE = 'Invalid email or password. Please try again.';
const SUSPENDED_ACCOUNT_MESSAGE = 'Your account has been suspended. Please contact support.';

function getAuthCookieOptions(maxAgeMs?: number): CookieOptions {
  const isProduction = env.NODE_ENV === 'production';
  const options: CookieOptions = {
    httpOnly: true,
    secure: isProduction,
    sameSite: isProduction ? 'none' : 'lax',
    path: '/',
  };
  if (typeof maxAgeMs === 'number') {
    options.maxAge = maxAgeMs;
  }
  return options;
}

function setAuthCookies(
  res: Response,
  accessToken: string,
  refreshToken: string,
  rememberMe = true
): void {
  res.cookie('access_token', accessToken, getAuthCookieOptions(rememberMe ? 3600 * 1000 : undefined));
  res.cookie(
    'refresh_token',
    refreshToken,
    getAuthCookieOptions(rememberMe ? 7 * 24 * 3600 * 1000 : undefined)
  );
}

export function clearAuthCookies(res: Response): void {
  const clearOptions = getAuthCookieOptions();
  res.clearCookie('access_token', clearOptions);
  res.clearCookie('refresh_token', clearOptions);
}

function formatUserResponse(user: IUser) {
  return {
    id: user._id.toString(),
    name: user.name,
    fullName: user.fullName,
    email: user.email,
    role: user.role,
    avatar: user.profileImage,
    title: user.title,
    organization: user.organization,
    plan: user.plan,
    timezone: user.timezone,
    settings: user.settings,
  };
}

function isDuplicateKeyError(err: any): boolean {
  return err?.code === 11000 || err?.cause?.code === 11000;
}

export class AuthController {
  static async register(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const { fullName, name: alternateName, email, password } = req.body;
      const normalizedEmail = String(email || '').trim().toLowerCase();
      const effectiveFullName = String(fullName || alternateName || '').trim();

      if (!effectiveFullName || effectiveFullName.length < 2) {
        res.status(400).json({
          success: false,
          message: 'Full name must be at least 2 characters.',
          code: 'VALIDATION_ERROR',
        });
        return;
      }

      if (!password || String(password).length < 8) {
        res.status(400).json({
          success: false,
          message: 'Password must be at least 8 characters.',
          code: 'VALIDATION_ERROR',
        });
        return;
      }

      const existingUser = await User.findOne({ email: normalizedEmail });
      if (existingUser) {
        res.status(409).json({
          success: false,
          message: DUPLICATE_EMAIL_MESSAGE,
          code: 'EMAIL_ALREADY_EXISTS',
        });
        return;
      }

      const salt = await bcrypt.genSalt(12);
      const passwordHash = await bcrypt.hash(password, salt);
      const firstName = effectiveFullName.split(/\s+/)[0] || 'Member';

      const user = await User.create({
        name: firstName,
        fullName: effectiveFullName,
        email: normalizedEmail,
        passwordHash,
      });

      const { accessToken, refreshToken } = generateTokens({
        userId: user._id.toString(),
        email: user.email,
        role: user.role,
      });

      setAuthCookies(res, accessToken, refreshToken, true);

      logger.info(`New user registered: ${user.email} (${user._id})`);

      res.status(201).json({
        success: true,
        message: 'Your ConnectX account has been created successfully!',
        data: {
          user: formatUserResponse(user),
          tokens: {
            accessToken,
            refreshToken,
          },
        },
      });
    } catch (error: any) {
      if (isDuplicateKeyError(error)) {
        res.status(409).json({
          success: false,
          message: DUPLICATE_EMAIL_MESSAGE,
          code: 'EMAIL_ALREADY_EXISTS',
        });
        return;
      }
      next(error);
    }
  }

  static async login(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const { email, password, rememberMe = true } = req.body;
      const normalizedEmail = String(email || '').trim().toLowerCase();

      const user = await User.findOne({ email: normalizedEmail });
      if (!user || !user.passwordHash) {
        res.status(401).json({
          success: false,
          message: INVALID_CREDENTIALS_MESSAGE,
          code: 'INVALID_CREDENTIALS',
        });
        return;
      }

      if (user.status === 'Blocked') {
        res.status(403).json({
          success: false,
          message: SUSPENDED_ACCOUNT_MESSAGE,
          code: 'ACCOUNT_SUSPENDED',
        });
        return;
      }

      const isMatch = await bcrypt.compare(String(password), user.passwordHash);
      if (!isMatch) {
        res.status(401).json({
          success: false,
          message: INVALID_CREDENTIALS_MESSAGE,
          code: 'INVALID_CREDENTIALS',
        });
        return;
      }

      // Use atomic updateOne so legacy user documents never fail unrelated schema validations on login
      await User.updateOne({ _id: user._id }, { $set: { lastSeen: new Date() } });

      const { accessToken, refreshToken } = generateTokens({
        userId: user._id.toString(),
        email: user.email,
        role: user.role,
      });

      setAuthCookies(res, accessToken, refreshToken, Boolean(rememberMe));

      logger.info(`User logged in: ${user.email}`);

      res.status(200).json({
        success: true,
        message: 'Signed in successfully.',
        data: {
          user: formatUserResponse(user),
          tokens: {
            accessToken,
            refreshToken,
          },
        },
      });
    } catch (error) {
      next(error);
    }
  }

  static async logout(_req: Request, res: Response): Promise<void> {
    clearAuthCookies(res);
    res.status(200).json({
      success: true,
      message: 'Logged out successfully.',
    });
  }

  static async refresh(req: Request, res: Response): Promise<void> {
    try {
      const refreshToken = req.cookies?.refresh_token || req.body?.refreshToken;
      if (!refreshToken) {
        res.status(401).json({
          success: false,
          message: 'Refresh token required.',
          code: 'REFRESH_TOKEN_REQUIRED',
        });
        return;
      }

      const decoded = verifyRefreshToken(refreshToken);
      const user = await User.findById(decoded.userId).select('-passwordHash');
      if (!user) {
        clearAuthCookies(res);
        res.status(401).json({
          success: false,
          message: 'User no longer exists.',
          code: 'USER_INACTIVE',
        });
        return;
      }

      if (user.status === 'Blocked') {
        clearAuthCookies(res);
        res.status(403).json({
          success: false,
          message: SUSPENDED_ACCOUNT_MESSAGE,
          code: 'ACCOUNT_SUSPENDED',
        });
        return;
      }

      const tokens = generateTokens({
        userId: user._id.toString(),
        email: user.email,
        role: user.role,
      });

      setAuthCookies(res, tokens.accessToken, tokens.refreshToken, true);

      res.status(200).json({
        success: true,
        message: 'Tokens refreshed.',
        data: {
          ...tokens,
          user: formatUserResponse(user),
        },
      });
    } catch {
      clearAuthCookies(res);
      res.status(401).json({
        success: false,
        message: 'Invalid or expired refresh token.',
        code: 'INVALID_REFRESH_TOKEN',
      });
    }
  }

  static async me(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.user) {
        res.status(401).json({
          success: false,
          message: 'Unauthorized',
          code: 'UNAUTHORIZED',
        });
        return;
      }

      const user = await User.findById(req.user.userId).select('-passwordHash');
      if (!user) {
        clearAuthCookies(res);
        res.status(401).json({
          success: false,
          message: 'Session user not found.',
          code: 'USER_NOT_FOUND',
        });
        return;
      }

      if (user.status === 'Blocked') {
        clearAuthCookies(res);
        res.status(403).json({
          success: false,
          message: SUSPENDED_ACCOUNT_MESSAGE,
          code: 'ACCOUNT_SUSPENDED',
        });
        return;
      }

      res.status(200).json({
        success: true,
        data: {
          user: formatUserResponse(user),
        },
      });
    } catch (err) {
      next(err);
    }
  }
}
