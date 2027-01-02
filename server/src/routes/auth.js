import express from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import prisma from '../prismaClient.js';
import config from '../config.js';
import crypto from 'crypto';
import { invalidateUserCache } from '../middleware/auth.js';
import {
  sendPasswordResetEmail,
  sendPasswordResetConfirmationEmail,
  sendEmailVerification,
  sendWelcomeEmail
} from '../services/emailNotifications.js';
import { signInWithGoogle, GoogleAuthError } from '../services/googleAuth.js';
import { findAccountForSignIn } from '../services/uclaTwinAccounts.js';
import { adoptApplicantAccount } from '../services/applicantAccounts.js';
import { recordLoginFailed, recordLoginOk, recordSecurityEvent } from '../services/analytics/securityEvents.js';
import { callerPlace, clearAddress, clearPlace, takeSignInAttempt } from '../services/signInLimiter.js';
import { limitConcurrency } from '../utils/limitConcurrency.js';
import {
  sanitizeExternalSignup,
  createVerificationToken,
  VERIFICATION_TTL_MS,
  newPasswordProblem,
  normalizeEmail
} from '../utils/externalTalent.js';

const router = express.Router();

// bcryptjs is pure JavaScript at cost 12: about a quarter of a second of this
// process's only thread per call. When a decision email sends ninety people to
// sign in at once, letting every call run interleaved means all ninety finish
// together at the end. Taking them two at a time does the same total work, but
// the first person in is through in a quarter of a second and the average wait
// halves.
const passwordWork = limitConcurrency(2);

/**
 * The user shape every endpoint in this file returns.
 *
 * One helper rather than the four inline destructurings this file used to
 * repeat, because the list of secrets on User is no longer memorable and a
 * fifth endpoint that forgets one is the likely failure. emailVerificationToken
 * is the field that made this worth centralizing: a caller who can read their
 * own verification token out of a login response can verify their address
 * without ever opening the mailbox, which is the entire thing verification is
 * for.
 */
const publicUser = (user) => {
  const {
    password: _password,
    resetToken: _resetToken,
    resetTokenExpiry: _resetTokenExpiry,
    emailVerificationToken: _emailVerificationToken,
    emailVerificationExpiry: _emailVerificationExpiry,
    googleId: _googleId,
    ...safe
  } = user;
  // Two derived booleans instead of the raw values. The UI has to be able to
  // tell somebody how they sign in - a Google-created account has no password,
  // and offering it a password box is a dead end - but googleId itself is a
  // stable Google account identifier the browser has no use for.
  return { ...safe, hasPassword: _password != null, hasGoogle: _googleId != null };
};

const signToken = (user) =>
  jwt.sign(
    { userId: user.id, email: user.email, role: user.role },
    config.jwtSecret,
    { expiresIn: config.jwtExpiresIn },
  );

/**
 * Which welcome the account gets. Branches on isExternalTalent rather than on
 * role for the same reason the rest of this file does: role USER covers both an
 * applicant tracking an application and a talent-portal student who has applied
 * to nothing, and sending either one the other's email describes an app they
 * cannot see.
 */
const welcomeAudience = (user) => {
  if (user.role === 'MEMBER' || user.role === 'ADMIN') return 'member';
  if (user.isExternalTalent) return 'talent';
  return 'candidate';
};

/**
 * The CTA lands on the client root, not on a per-audience path. The root route
 * already redirects by role and isExternalTalent, so one link stays correct for
 * all three audiences and cannot rot when a page moves.
 *
 * Callers await this but must never fail on it. sendWelcomeEmail returns
 * { success } and does not throw. A welcome that did not send is no reason to
 * fail a signup, or to reject a verification the person already completed.
 */
const sendWelcome = (user) =>
  sendWelcomeEmail(user.email, user.fullName, {
    audience: welcomeAudience(user),
    ctaUrl: config.clientUrl
  });

// Register new user
router.post('/register', async (req, res) => {
  try {
    const { email: rawEmail, password, fullName, graduationClass, studentId } = req.body;

    // Stored lowercased. This endpoint used to keep whatever case was typed,
    // which made `Joe@ucla.edu` and `joe@ucla.edu` two different rows to the
    // unique index and one mailbox to everybody else.
    const email = normalizeEmail(rawEmail);

    // Validate required fields
    if (!email || !password || !fullName || !graduationClass || !studentId) {
      return res.status(400).json({ error: 'All fields are required' });
    }
    
    // Validate student ID is exactly 9 digits
    if (!/^\d{9}$/.test(studentId.toString())) {
      return res.status(400).json({ error: 'Student ID must be exactly 9 digits' });
    }

    const passwordProblem = newPasswordProblem(password);
    if (passwordProblem) return res.status(400).json({ error: passwordProblem });
    
    // Check if user already exists
    const existingUser = await prisma.user.findFirst({
      where: { email: { equals: email, mode: 'insensitive' } }
    });
    
    if (existingUser) {
      return res.status(400).json({ error: 'User already exists with this email. Sign in instead.' });
    }
    
    // Check if student ID is already taken
    const existingStudentId = await prisma.user.findFirst({
      where: { studentId: studentId }
    });

    if (existingStudentId) {
      // The email check above already returned, so reaching here means the
      // address is free and the student ID is not: the same person, under
      // another address. Google sign-in makes that likelier than it used to be
      // - it creates an account from whatever address Google reports and never
      // asks for a student ID, so somebody who signed in with a personal Gmail
      // arrives here with a perfectly good account they cannot see.
      //
      // Say what to do about it. The disclosure is unchanged: that this student
      // ID is registered is exactly what the old wording leaked. Which mailbox
      // holds it is not disclosed, because that would be a way to enumerate
      // people's addresses from a student ID.
      return res.status(400).json({
        error: 'That student ID already has an account under a different email address. Sign in with that account instead, or use "Forgot password?" if you cannot get into it.',
        code: 'STUDENT_ID_TAKEN'
      });
    }

    // Hash password
    const hashedPassword = await passwordWork(() => bcrypt.hash(password, 12));

    // Create user, unverified. The address has been typed, not proved - the
    // same standing a talent-portal signup starts from, and for the same
    // reason: everything we later show or send this person is keyed to a
    // mailbox nobody has demonstrated they can read.
    const { token: verificationToken, expiresAt } = createVerificationToken();

    const user = await prisma.user.create({
      data: {
        email,
        password: hashedPassword,
        fullName,
        graduationClass,
        studentId: studentId,
        emailVerificationToken: verificationToken,
        emailVerificationExpiry: expiresAt
      }
    });
    
    // If user role is USER, automatically create a candidate record
    if (user.role === 'USER') {
      try {
        // Split full name into first and last name
        const nameParts = fullName.trim().split(' ');
        const firstName = nameParts[0] || '';
        const lastName = nameParts.slice(1).join(' ') || '';
        
        await prisma.candidate.create({
          data: {
            studentId: studentId,
            firstName,
            lastName,
            email,
          }
        });
        console.log(`Created candidate record for user: ${email}`);
      } catch (candidateError) {
        console.error('Error creating candidate record:', candidateError);
        // Don't fail the registration if candidate creation fails
        // The user can still be created and function normally
      }
    }
    
    // A send failure must not fail the signup - the account exists either way
    // and the app offers a resend. Same rule as register-external.
    await sendEmailVerification(user.email, user.fullName, verificationLink(verificationToken, user));

    // Generate JWT token
    const token = jwt.sign(
      { userId: user.id, email: user.email, role: user.role },
      config.jwtSecret,
      { expiresIn: config.jwtExpiresIn },
    );

    // Return user info and token. resetToken/resetTokenExpiry are stripped
    // alongside the password - this payload now goes to Talent Partner Network
    // clients too, and a live reset token is an account takeover primitive.
    //
    // A session is issued before verification on purpose, matching
    // register-external: it lets the app render a real "check your email" state
    // with a working resend instead of a dead end. It grants nothing that
    // matters - onboarding checks emailVerifiedAt, not the session.
    const userWithoutPassword = publicUser(user);
    res.status(201).json({
      message: 'Account created. Check your email for a verification link.',
      user: userWithoutPassword,
      token
    });

  } catch (error) {
    console.error('Registration error:', error);
    res.status(500).json({ error: 'Failed to create user' });
  }
});

// Login user
router.post('/login', async (req, res) => {
  try {
    const { email, password } = req.body;
    
    if (!email || !password) {
      return res.status(400).json({ error: 'Email and password are required' });
    }

    const place = callerPlace(req);
    const waitSeconds = takeSignInAttempt(email, place);
    if (waitSeconds > 0) {
      recordSecurityEvent({
        kind: 'RATE_LIMITED', severity: 'WARN', role: 'ANON', ip: req.ip,
        path: '/api/auth/login', method: 'POST', status: 429, detail: { email: normalizeEmail(email) }
      });
      const minutes = Math.ceil(waitSeconds / 60);
      // The same answer whether or not the address has an account.
      return res.set('Retry-After', String(waitSeconds)).status(429).json({
        error: `Too many sign-in attempts. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}, or use "Forgot password?" to set a new one.`,
        code: 'TOO_MANY_ATTEMPTS'
      });
    }
    
    // Case-insensitive: rows created before the Google migration could hold the
    // address exactly as it was typed, and somebody who signed up as
    // `Joe@ucla.edu` types `joe@ucla.edu` soon enough. Either UCLA spelling
    // reaches the person's active account (see findAccountForSignIn).
    let user = await findAccountForSignIn(normalizeEmail(email));

    // Every refusal below is reported for Site Analytics' brute-force detection.
    // Fire-and-forget: it can neither fail nor slow the answer.
    const refused = (reason) => recordLoginFailed({ email, ip: req.ip, reason });

    if (!user) {
      refused('unknown_email');
      return res.status(401).json({ error: 'Invalid email or password' });
    }

    // No password at all, which is not the same as a wrong one. Saying so is
    // the only way the person learns which button actually works; it discloses
    // that the address has an account, which /register already does.
    if (!user.password) {
      refused('google_account');
      return res.status(401).json({
        error: 'This account signs in with Google. Use "Continue with Google", or use Forgot password to set one.',
        code: 'GOOGLE_ACCOUNT'
      });
    }

    // Verify password
    const isValidPassword = await passwordWork(() => bcrypt.compare(password, user.password));

    if (!isValidPassword) {
      refused('wrong_password');
      return res.status(401).json({ error: 'Invalid email or password' });
    }

    if (user.isActive === false) {
      refused('deactivated');
      return res.status(401).json({ error: 'Account deactivated' });
    }

    // A talent account whose verified address is an applicant's becomes that
    // applicant's account here, as it does on Google sign-in. Without this a
    // talent account made with a password stayed one for good, and every
    // candidate page, interview sign-up included, sent it to /talent/profile.
    user = await adoptApplicantAccount(user);

    clearPlace(email, place);
    recordLoginOk({ user, ip: req.ip });

    // Generate JWT token
    const token = jwt.sign(
      { userId: user.id, email: user.email, role: user.role },
      config.jwtSecret,
      { expiresIn: config.jwtExpiresIn },
    );

    // Return user info and token. resetToken/resetTokenExpiry are stripped
    // alongside the password - this payload now goes to Talent Partner Network
    // clients too, and a live reset token is an account takeover primitive.
    const userWithoutPassword = publicUser(user);
    res.json({
      message: 'Login successful',
      user: userWithoutPassword,
      token
    });

  } catch (error) {
    console.error('Login error:', error);
    res.status(500).json({ error: 'Login failed' });
  }
});

/**
 * POST /api/auth/google - body { credential }
 *
 * `credential` is an ID token from Google Identity Services: a JWT Google signed
 * for our own client id. There is no redirect leg and no code exchange, so there
 * is no client secret involved - the browser is handed a signed assertion and
 * this endpoint checks the signature.
 *
 * Public, like /login. The work of deciding who the token belongs to lives in
 * services/googleAuth.js.
 */
router.post('/google', async (req, res) => {
  try {
    const { user, isNewAccount } = await signInWithGoogle(req.body?.credential);

    // The only signup path that skips verification: Google has already proved
    // the address (an unverified google email is refused outright), so the
    // account is live the moment it is created and the welcome is the first
    // and only mail it gets.
    if (isNewAccount) {
      await sendWelcome(user);
    }

    recordLoginOk({ user, ip: req.ip, path: '/api/auth/google' });

    res.status(isNewAccount ? 201 : 200).json({
      message: isNewAccount ? 'Account created' : 'Signed in with Google',
      user: publicUser(user),
      token: signToken(user),
      isNewAccount
    });
  } catch (error) {
    if (error instanceof GoogleAuthError) {
      recordLoginFailed({ email: null, ip: req.ip, reason: `google:${error.code || 'refused'}`, path: '/api/auth/google' });
      return res.status(error.status).json({ error: error.message, code: error.code });
    }
    console.error('Google sign-in error:', error);
    res.status(500).json({ error: 'Google sign-in failed' });
  }
});

// Verify token (for checking if user is still authenticated)
router.get('/verify', async (req, res) => {
  try {
    const token = req.headers.authorization?.replace('Bearer ', '');
    
    if (!token) {
      return res.status(401).json({ error: 'No token provided' });
    }
    
    const decoded = jwt.verify(token, config.jwtSecret);
    const user = await prisma.user.findUnique({
      where: { id: decoded.userId }
    });
    
    if (!user) {
      return res.status(401).json({ error: 'User not found' });
    }

    if (user.isActive === false) {
      return res.status(401).json({ error: 'Account deactivated' });
    }
    
    const userWithoutPassword = publicUser(user);
    res.json({ user: userWithoutPassword });
    
  } catch (error) {
    console.error('Token verification error:', error);
    res.status(401).json({ error: 'Invalid token' });
  }
});

const RESET_TTL_MS = 30 * 60 * 1000;
const RESET_MIN_INTERVAL_MS = 60 * 1000;

router.post('/forgot-password', async (req, res) => {
  const { email } = req.body;

  try {
    // The same lookup as /login: this has to find the account somebody actually
    // has, not the one whose casing or UCLA spelling they remembered.
    const user = await findAccountForSignIn(normalizeEmail(email));

    if (!user) {
      // Don't reveal if email exists
      return res.json({ message: 'If that email exists, a reset link has been sent.' });
    }

    // Talent Partner Network clients have no self-service password reset - an
    // admin sets their password. This endpoint is unauthenticated, so the
    // containment middleware cannot see the role; the check has to live here.
    // Same generic response as an unknown email, and no token is minted.
    if (user.role === 'CLIENT') {
      return res.json({ message: 'If that email exists, a reset link has been sent.' });
    }

    // One email a minute, so nobody can flood a mailbox from this form. The link
    // already sent still works. The answer does not change, like the ones above.
    const sentAt = user.resetTokenExpiry ? new Date(user.resetTokenExpiry).getTime() - RESET_TTL_MS : 0;
    const sinceLast = Date.now() - sentAt;
    if (user.resetToken && sinceLast >= 0 && sinceLast < RESET_MIN_INTERVAL_MS) {
      return res.json({ message: 'If that email exists, a reset link has been sent.' });
    }

    const resetToken = crypto.randomBytes(32).toString('hex');
    const resetTokenExpiry = new Date(Date.now() + RESET_TTL_MS);

    await prisma.user.update({
      // By id, not email: the lookup above is case-insensitive, so the address
      // as typed is not necessarily the address as stored.
      where: { id: user.id },
      data: {
        resetToken,
        resetTokenExpiry
      }
    });

    const resetLink = `${config.clientUrl}/reset-password?token=${resetToken}`;
    // The stored address, not the typed one - a reset link must go to the
    // mailbox on the account, not to whatever casing arrived in the request.
    await sendPasswordResetEmail(user.email, resetLink);

    res.json({ message: 'If that email exists, a reset link has been sent.' });

  } catch (error) {
    console.error('Forgot password error:', error);
    res.status(500).json({ error: 'Something went wrong' });
  }
});

router.post('/reset-password', async (req, res) => {
  const { token, newPassword } = req.body;

  try {
    if (!token || !newPassword) {
      return res.status(400).json({ error: 'Missing token or new password' });
    }

    const passwordProblem = newPasswordProblem(newPassword);
    if (passwordProblem) return res.status(400).json({ error: passwordProblem });

    const user = await prisma.user.findFirst({
      where: {
        resetToken: token,
        resetTokenExpiry: {
          gte: new Date(), // ensure not expired
        },
      },
    });

    if (!user) {
      return res.status(400).json({ error: 'Invalid or expired token' });
    }

    // Belt and braces for the forgot-password guard above: a CLIENT should
    // never hold a reset token, and if one exists it is not honoured.
    if (user.role === 'CLIENT') {
      return res.status(400).json({ error: 'Invalid or expired token' });
    }

    const hashedPassword = await passwordWork(() => bcrypt.hash(newPassword, 12));

    await prisma.user.update({
      where: { id: user.id },
      data: {
        password: hashedPassword,
        resetToken: null,
        resetTokenExpiry: null,
      },
    });

    clearAddress(user.email);

    // Send confirmation email to the account email only; never expose the token or new password.
    if (user.email) {
      try {
        const confirmationResult = await sendPasswordResetConfirmationEmail(user.email, user.fullName);
        if (!confirmationResult.success) {
          console.error('Failed to send password reset confirmation email:', confirmationResult.error);
        }
      } catch (confirmationError) {
        console.error('Error sending password reset confirmation email:', confirmationError);
      }
    }

    res.json({ message: 'Password reset successful' });
  } catch (error) {
    console.error('Reset password error:', error); // this is what you check in terminal
    res.status(500).json({ error: 'Something went wrong' });
  }
});

// Register new member (special endpoint)
router.post('/register-member', async (req, res) => {
  try {
    const { email: rawEmail, password, fullName, graduationClass, studentId, accessToken } = req.body;

    // Lowercased on write, same reason as /register above.
    const email = normalizeEmail(rawEmail);

    if (!accessToken || accessToken !== config.memberRegistrationToken) {
      return res.status(403).json({ error: 'Unauthorized access' });
    }
    
    // Validate required fields
    if (!email || !password || !fullName || !graduationClass || !studentId) {
      return res.status(400).json({ error: 'All fields are required' });
    }
    
    // Validate student ID is exactly 9 digits
    if (!/^\d{9}$/.test(studentId.toString())) {
      return res.status(400).json({ error: 'Student ID must be exactly 9 digits' });
    }

    const passwordProblem = newPasswordProblem(password);
    if (passwordProblem) return res.status(400).json({ error: passwordProblem });
    
    // Check if user already exists
    const existingUser = await prisma.user.findFirst({
      where: { email: { equals: email, mode: 'insensitive' } }
    });
    
    if (existingUser) {
      return res.status(400).json({ error: 'User already exists with this email. Sign in instead.' });
    }
    
    // Check if student ID is already taken
    const existingStudentId = await prisma.user.findFirst({
      where: { studentId: studentId }
    });
    
    if (existingStudentId) {
      return res.status(400).json({ error: 'Student ID is already registered' });
    }
    
    // Hash password
    const hashedPassword = await passwordWork(() => bcrypt.hash(password, 12));
    
    // Create user with MEMBER role
    const user = await prisma.user.create({
      data: {
        email,
        password: hashedPassword,
        fullName,
        graduationClass,
        studentId: studentId,
        role: 'MEMBER', // Automatically set as MEMBER
      }
    });

    // Sent at creation rather than after verification, because this path issues
    // no verification link: it is gated on the member registration token, and
    // nothing downstream checks emailVerifiedAt for a MEMBER.
    await sendWelcome(user);

    // Generate JWT token
    const token = jwt.sign(
      { userId: user.id, email: user.email, role: user.role },
      config.jwtSecret,
      { expiresIn: config.jwtExpiresIn },
    );

    // Return user info and token. resetToken/resetTokenExpiry are stripped
    // alongside the password - this payload now goes to Talent Partner Network
    // clients too, and a live reset token is an account takeover primitive.
    const userWithoutPassword = publicUser(user);
    res.status(201).json({
      message: 'Member created successfully',
      user: userWithoutPassword,
      token
    });
    
  } catch (error) {
    console.error('Member registration error:', error);
    res.status(500).json({ error: 'Failed to create member' });
  }
});

// ---------------------------------------------------------------------------
// External talent portal: public self-signup for UCLA students
// ---------------------------------------------------------------------------
//
// Separate from POST /register rather than a flag on it. That endpoint creates a
// Candidate row, because the people who reach it are applicants tracking an
// application; these people have not applied to anything, and a Candidate row
// for each of them would put strangers in the recruiting pipeline. Two
// endpoints, two meanings, and neither has to branch on the other's case.

// Two landing pages, one token. A talent-portal account verifies into the
// portal it signed up for; a candidate has no portal and lands on a page that
// sends them on to their dashboard. Same POST /verify-email behind both.
const verificationLink = (token, user) =>
  user?.isExternalTalent
    ? `${config.clientUrl}/talent/verify?token=${token}`
    : `${config.clientUrl}/verify-email?token=${token}`;

// A resend is a mail send triggered by an unauthenticated caller, so it needs a
// floor. Derived from the stored expiry rather than a separate issuedAt column:
// expiry minus the TTL is when the current token was minted.
const RESEND_MIN_INTERVAL_MS = 60 * 1000;

const tokenIssuedAt = (user) =>
  user.emailVerificationExpiry
    ? new Date(user.emailVerificationExpiry.getTime() - VERIFICATION_TTL_MS)
    : null;

router.post('/register-external', async (req, res) => {
  try {
    const { value, errors } = sanitizeExternalSignup(req.body || {});
    if (errors.length > 0) {
      return res.status(400).json({ error: errors[0], errors });
    }

    const existing = await prisma.user.findUnique({ where: { email: value.email } });

    // An existing but never-verified account is not evidence of anything: nobody
    // has proved they read that mailbox, so there is nothing to protect and the
    // signup simply takes it over. This is what keeps one abandoned typo - or
    // someone squatting a classmate's address - from locking the real owner out
    // of their own email forever.
    // The !googleId clause is belt and braces. A Google-created account always
    // has emailVerifiedAt set, so it cannot reach this branch today - but that
    // invariant lives in another file, and if it ever slipped, this branch
    // would let a stranger overwrite the password and name of a Google-linked
    // account while leaving googleId in place, so both credentials would work.
    if (existing && existing.role === 'USER' && existing.isExternalTalent
        && !existing.emailVerifiedAt && !existing.googleId) {
      const { token, expiresAt } = createVerificationToken();
      const user = await prisma.user.update({
        where: { id: existing.id },
        data: {
          password: await passwordWork(() => bcrypt.hash(value.password, 12)),
          fullName: value.fullName,
          graduationClass: value.graduationYear,
          emailVerificationToken: token,
          emailVerificationExpiry: expiresAt
        }
      });

      // A send failure must not fail the signup - the account exists either way
      // and the portal offers a resend.
      await sendEmailVerification(user.email, user.fullName, verificationLink(token, user));

      return res.status(201).json({
        message: 'Account created. Check your UCLA email for a verification link.',
        user: publicUser(user),
        token: signToken(user)
      });
    }

    if (existing) {
      // Deliberately explicit rather than the generic "if that email exists"
      // wording /forgot-password uses. This is a signup form: telling someone
      // their address is already registered is the only way they can act on it,
      // and it matches POST /register. The disclosure is that a given ucla.edu
      // address has an account here, which is the same thing the login form
      // leaks to anyone who tries it.
      return res.status(400).json({ error: 'An account already exists for this email. Sign in instead.' });
    }

    const { token, expiresAt } = createVerificationToken();

    const user = await prisma.user.create({
      data: {
        email: value.email,
        password: await passwordWork(() => bcrypt.hash(value.password, 12)),
        fullName: value.fullName,
        // Four bare digits, not "Spring 2027" - see sanitizeExternalSignup.
        graduationClass: value.graduationYear,
        role: 'USER',
        isExternalTalent: true,
        emailVerificationToken: token,
        emailVerificationExpiry: expiresAt
      }
    });

    await sendEmailVerification(user.email, user.fullName, verificationLink(token, user));

    // A session is issued before verification on purpose: it lets the portal
    // render a real "verify your email" state and a working resend button
    // instead of a dead end. It grants nothing - every route that puts a resume
    // in front of a partner checks emailVerifiedAt, not the token.
    res.status(201).json({
      message: 'Account created. Check your UCLA email for a verification link.',
      user: publicUser(user),
      token: signToken(user)
    });
  } catch (error) {
    console.error('External registration error:', error);
    res.status(500).json({ error: 'Failed to create account' });
  }
});

router.post('/verify-email', async (req, res) => {
  try {
    const token = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
    if (!token) {
      return res.status(400).json({ error: 'Missing verification token' });
    }

    const user = await prisma.user.findUnique({ where: { emailVerificationToken: token } });

    if (!user) {
      return res.status(400).json({ error: 'That verification link is invalid or has already been used.' });
    }

    if (!user.emailVerificationExpiry || user.emailVerificationExpiry < new Date()) {
      return res.status(400).json({
        error: 'That verification link has expired. Sign in and request a new one.',
        expired: true
      });
    }

    // Scoped to the token still being present, not just to the id. Two requests
    // carrying the same live token can both get past the reads above, and a
    // write matching on id alone would let both of them believe they did the
    // verifying. Matching on the token means exactly one clears it, and
    // count tells that one apart from the one that lost.
    const claim = await prisma.user.updateMany({
      where: { id: user.id, emailVerificationToken: token },
      data: {
        emailVerifiedAt: user.emailVerifiedAt || new Date(),
        // Cleared so the link is single-use. A second click gets the "invalid or
        // already used" message above, which is the honest answer.
        emailVerificationToken: null,
        emailVerificationExpiry: null
      }
    });

    const found = await prisma.user.findUnique({ where: { id: user.id } });

    if (!found) {
      return res.status(400).json({ error: 'That verification link is invalid or has already been used.' });
    }

    // The address is proven from this moment, so an applicant who signed up on
    // the talent form gets their applicant account now rather than at their
    // next sign-in.
    const verified = await adoptApplicantAccount(found);

    invalidateUserCache(verified.id);

    // Both password signup paths land here, and this is the first moment either
    // one has a mailbox somebody has demonstrably read. So this is where the
    // welcome goes, not at signup, where it would be a second mail to an
    // address that may never be confirmed.
    //
    // Two conditions, each ruling out a different double-send. The claim rules
    // out a concurrent request that verified the same token. The pre-update
    // emailVerifiedAt rules out a future path that re-verifies an account which
    // was already verified, which cannot happen today because verifying clears
    // the token.
    if (claim.count === 1 && !user.emailVerifiedAt) {
      await sendWelcome(verified);
    }

    res.json({
      message: 'Email verified',
      user: publicUser(verified),
      token: signToken(verified)
    });
  } catch (error) {
    console.error('Email verification error:', error);
    res.status(500).json({ error: 'Failed to verify email' });
  }
});

router.post('/resend-verification', async (req, res) => {
  // Unlike the signup form, this one reveals nothing: the response is identical
  // whether the address is unknown, already verified, or was just re-sent.
  const generic = { message: 'If that account needs verification, a new link is on its way.' };

  try {
    const email = normalizeEmail(req.body?.email);
    if (!email) {
      return res.status(400).json({ error: 'Enter your email address.' });
    }

    // Ignoring case, like /login: older accounts hold the address as it was typed.
    const user = await prisma.user.findFirst({ where: { email: { equals: email, mode: 'insensitive' } } });

    // Both self-signup paths issue verification links, so both can resend. A
    // staff account cannot: those are created by an admin and never gated on
    // emailVerifiedAt, so there is no link to reissue.
    const selfRegistered = user?.isExternalTalent === true || user?.role === 'USER';
    if (!user || user.emailVerifiedAt || !selfRegistered) {
      return res.json(generic);
    }

    const issuedAt = tokenIssuedAt(user);
    if (issuedAt && Date.now() - issuedAt.getTime() < RESEND_MIN_INTERVAL_MS) {
      // Silently within the cooldown. Saying so would turn this into a probe
      // for "did this person just sign up?".
      return res.json(generic);
    }

    const { token, expiresAt } = createVerificationToken();
    await prisma.user.update({
      where: { id: user.id },
      data: { emailVerificationToken: token, emailVerificationExpiry: expiresAt }
    });

    await sendEmailVerification(user.email, user.fullName, verificationLink(token, user));

    res.json(generic);
  } catch (error) {
    console.error('Resend verification error:', error);
    res.status(500).json({ error: 'Failed to resend verification email' });
  }
});

export default router; 