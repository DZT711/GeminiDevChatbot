import express from 'express';
import bcrypt from 'bcryptjs';
import * as jose from 'jose';
import crypto from 'crypto';
import { eq, sql, inArray } from 'drizzle-orm';
import path from 'path';
import { db } from '../db/index.js';
import { users, accounts, userPreferences, apiKeys, customSkills, sessions, messages, modelInformation } from '../db/schema.js';
import { encryptKey, decryptKey } from '../lib/encryption.js';
import { CLASSIFICATION_MODEL, EMBEDDING_MODEL } from '../agent/agent.config.js';
import { di } from "../di.js";
import {
  getBaseUrl,
  isAuthConfigError,
  signControllerJwt,
  verifyControllerJwt,
} from './utils.js';

export const router = express.Router();

router.post('/auth/register', async (req, res) => {
  try {
    const { email, password } = req.body;
    if (!email || !password) return res.status(400).json({ error: 'Email and password required' });
    
    const existing = await db.query.users.findFirst({ where: eq(users.email, email) });
    if (existing) return res.status(400).json({ error: 'Email in use' });

    const hash = await bcrypt.hash(password, 10);
    const isSpecialAdmin = email === 'nguyensihuynsh711@gmail.com';
    const [user] = await db.insert(users).values({
      email,
      passwordHash: hash,
      role: isSpecialAdmin ? 'ADMIN' : 'USER'
    }).returning();

    const token = await signControllerJwt({ id: user.id, email: user.email, role: user.role || 'USER' }, '7d');

    res.json({ user: { id: user.id, email: user.email, role: user.role || 'USER' }, token });
  } catch (e: any) {
    if (isAuthConfigError(e)) {
      return res.status(503).json({ code: 'AUTH_CONFIG_UNAVAILABLE', error: e.message });
    }
    res.status(500).json({ error: e.message });
  }
});


router.post('/auth/login', async (req, res) => {
  try {
    const { email, password } = req.body;
    if (!email || !password) return res.status(400).json({ error: 'Email and password required' });
    
    const user = await db.query.users.findFirst({ where: eq(users.email, email) });
    if (!user || !user.passwordHash) return res.status(401).json({ error: 'Invalid credentials' });

    const valid = await bcrypt.compare(password, user.passwordHash);
    if (!valid) return res.status(401).json({ error: 'Invalid credentials' });

    if (user.email === 'nguyensihuynsh711@gmail.com' && user.role !== 'ADMIN') {
      await db.update(users).set({ role: 'ADMIN' }).where(eq(users.id, user.id));
      user.role = 'ADMIN';
    }

    const token = await signControllerJwt({ id: user.id, email: user.email, role: user.role || 'USER' }, '7d');

    res.json({ user: { id: user.id, email: user.email, role: user.role || 'USER' }, token });
  } catch (e: any) {
    if (isAuthConfigError(e)) {
      return res.status(503).json({ code: 'AUTH_CONFIG_UNAVAILABLE', error: e.message });
    }
    res.status(500).json({ error: e.message });
  }
});


router.put('/auth/me', async (req, res) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'No token' });
    }
    
    const token = authHeader.split(' ')[1];
    const { payload } = await verifyControllerJwt(token);
    
    if (!payload || !payload.id) {
      return res.status(401).json({ error: 'Invalid token' });
    }

    const { name, avatarUrl, customInstructions } = req.body;
    const [user] = await db.update(users)
      .set({ name, avatarUrl, customInstructions })
      .where(eq(users.id, payload.id as string))
      .returning();

    const currentUser = await db.query.users.findFirst({
      where: eq(users.id, payload.id as string),
      with: { accounts: true }
    });
    const githubToken = currentUser?.accounts?.find(a => a.provider === 'github')?.accessToken;

    res.json({ id: user.id, email: user.email, name: user.name, avatarUrl: user.avatarUrl, customInstructions: user.customInstructions, githubToken });
  } catch (e: any) {
    if (isAuthConfigError(e)) {
      return res.status(503).json({ code: 'AUTH_CONFIG_UNAVAILABLE', error: e.message });
    }
    res.status(500).json({ error: e.message });
  }
});


router.post('/auth/guest', async (req, res) => {
  try {
    const guestEmail = `guest_${crypto.randomUUID()}@guest.local`;
    const [user] = await db.insert(users).values({
      email: guestEmail,
      name: 'Guest User',
    }).returning();

    const token = await signControllerJwt({ id: user.id, email: user.email, role: 'GUEST', isGuest: true }, '1d');

    res.json({ user: { id: user.id, email: user.email, name: user.name, isGuest: true }, token });
  } catch (e: any) {
    if (isAuthConfigError(e)) {
      return res.status(503).json({ code: 'AUTH_CONFIG_UNAVAILABLE', error: e.message });
    }
    res.status(500).json({ error: e.message });
  }
});

// POST /proxy - General proxy to bypass CORS

router.get('/auth/me', async (req, res) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'No token' });
    }
    
    const token = authHeader.split(' ')[1];
    const { payload } = await verifyControllerJwt(token);
    
    if (!payload || !payload.id) {
      return res.status(401).json({ error: 'Invalid token' });
    }

    const user = await db.query.users.findFirst({
      where: eq(users.id, payload.id as string),
      with: { accounts: true }
    });
    if (!user) return res.status(401).json({ error: 'User not found' });
    
    let userRole = user.role;
    if (user.email === 'nguyensihuynsh711@gmail.com' && user.role !== 'ADMIN') {
      await db.update(users).set({ role: 'ADMIN' }).where(eq(users.id, user.id));
      userRole = 'ADMIN';
    }

    const githubAccount = user.accounts?.find(a => a.provider === 'github');
    const githubToken = githubAccount?.accessToken;

    res.json({ 
      id: user.id, 
      email: user.email, 
      name: user.name, 
      avatarUrl: user.avatarUrl, 
      role: userRole,
      customInstructions: user.customInstructions, 
      isGuest: !!payload.isGuest,
      githubToken
    });
  } catch (e: any) {
    if (isAuthConfigError(e)) {
      return res.status(503).json({ code: 'AUTH_CONFIG_UNAVAILABLE', error: e.message });
    }
    res.status(401).json({ error: 'Unauthorized' });
  }
});


router.get(['/auth/github/url', '/auth/github/url/'], (req, res) => {
  try {
    if (!process.env.GITHUB_CLIENT_ID) {
      return res.status(501).json({ error: 'GitHub OAuth is not configured. Missing GITHUB_CLIENT_ID.' });
    }
    const redirectUri = `${getBaseUrl(req)}/api/auth/github/callback`;
    const url = `https://github.com/login/oauth/authorize?client_id=${process.env.GITHUB_CLIENT_ID}&redirect_uri=${encodeURIComponent(redirectUri)}&scope=user:email%20repo`;
    res.json({ url });
  } catch (err: any) {
    res.status(500).json({ error: err.message });
  }
});


router.get(['/auth/github/callback', '/auth/github/callback/'], async (req, res) => {
  const errorParam = (req.query.error as string) || (req.query.error_description as string);
  if (errorParam) {
    const errorMsg = req.query.error === 'access_denied'
      ? 'You cancelled GitHub sign-in. Please try again.'
      : (req.query.error_description as string || errorParam || 'GitHub authentication failed');
    const err = encodeURIComponent(errorMsg);
    return res.send(`
      <html>
        <body>
          <script>
            if (window.opener && window.opener !== window) {
              window.opener.postMessage({ type: 'OAUTH_AUTH_ERROR', error: '${err}' }, '*');
              window.close();
            } else {
              window.location.href = '/auth/callback?error=${err}';
            }
          </script>
          <p>Authentication cancelled. This window should close automatically.</p>
        </body>
      </html>
    `);
  }

  const code = req.query.code as string;
  if (!code) {
    const err = encodeURIComponent('No authorization code provided by GitHub. Please retry.');
    return res.send(`
      <html>
        <body>
          <script>
            if (window.opener && window.opener !== window) {
              window.opener.postMessage({ type: 'OAUTH_AUTH_ERROR', error: '${err}' }, '*');
              window.close();
            } else {
              window.location.href = '/auth/callback?error=${err}';
            }
          </script>
          <p>No authorization code received. This window should close automatically.</p>
        </body>
      </html>
    `);
  }

  try {
    // 1. Get access token
    const tokenResponse = await fetch('https://github.com/login/oauth/access_token', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
      },
      body: JSON.stringify({
        client_id: process.env.GITHUB_CLIENT_ID,
        client_secret: process.env.GITHUB_CLIENT_SECRET,
        code,
      }),
    });
    const tokenData = await tokenResponse.json();
    if (tokenData.error) throw new Error(tokenData.error_description || tokenData.error);

    // 2. Get user info
    const userResponse = await fetch('https://api.github.com/user', {
      headers: {
        'Authorization': `Bearer ${tokenData.access_token}`,
        'Accept': 'application/json',
      },
    });
    const userData = await userResponse.json();

    let email = userData.email;
    // 3. GitHub users might have hidden emails
    if (!email) {
      const emailsResponse = await fetch('https://api.github.com/user/emails', {
        headers: {
          'Authorization': `Bearer ${tokenData.access_token}`,
          'Accept': 'application/json',
        },
      });
      const emailsData = await emailsResponse.json();
      const primaryEmail = emailsData.find((e: any) => e.primary && e.verified);
      email = primaryEmail ? primaryEmail.email : emailsData[0]?.email;
    }
    
    if (!email) throw new Error('No email found from GitHub');

    // 4. Upsert user entirely using drizzle
    // Check if user exists via email or accounts table
    let user = await db.query.users.findFirst({ where: eq(users.email, email) });
    const isSpecialAdmin = email === 'nguyensihuynsh711@gmail.com';
    if (!user) {
      [user] = await db.insert(users).values({
        email: email,
        name: userData.name || userData.login,
        avatarUrl: userData.avatar_url,
        role: isSpecialAdmin ? 'ADMIN' : 'USER',
      }).returning();
    } else if (isSpecialAdmin && user.role !== 'ADMIN') {
      [user] = await db.update(users).set({ role: 'ADMIN' }).where(eq(users.id, user.id)).returning();
    }

    // Check account mapping
    const existingAccount = await db.query.accounts.findFirst({
      where: (accounts, { eq, and }) =>
        and(eq(accounts.provider, 'github'), eq(accounts.providerAccountId, String(userData.id)))
    });

    if (!existingAccount) {
      await db.insert(accounts).values({
        userId: user.id,
        provider: 'github',
        providerAccountId: String(userData.id),
        accessToken: tokenData.access_token,
      });
    } else {
      await db.update(accounts)
        .set({ accessToken: tokenData.access_token })
        .where(eq(accounts.id, existingAccount.id));
    }

    const token = await signControllerJwt({ id: user.id, email: user.email, role: user.role || 'USER' }, '7d');

    // Send success message to parent window and close popup
    res.send(`
      <html>
        <body>
          <script>
            if (window.opener && window.opener !== window) {
              window.opener.postMessage({ type: 'OAUTH_AUTH_SUCCESS', token: '${token}' }, '*');
              window.close();
            } else {
              window.location.href = '/auth/callback?token=${token}';
            }
          </script>
          <p>Authentication successful. This window should close automatically.</p>
        </body>
      </html>
    `);
  } catch (e: any) {
    console.error('GitHub oauth error:', e);
    const errMessage = e.cause ? e.cause.message : e.message;
    const err = encodeURIComponent(errMessage);
    res.send(`
      <html>
        <body>
          <script>
            if (window.opener && window.opener !== window) {
              window.opener.postMessage({ type: 'OAUTH_AUTH_ERROR', error: '${err}' }, '*');
              window.close();
            } else {
              window.location.href = '/auth/callback?error=${err}';
            }
          </script>
          <p>Authentication failed. This window should close automatically.</p>
        </body>
      </html>
    `);
  }
});


router.get(['/auth/google/url', '/auth/google/url/'], (req, res) => {
  if (!process.env.GOOGLE_CLIENT_ID) {
    return res.status(501).json({ error: 'Google OAuth is not configured. Missing GOOGLE_CLIENT_ID.' });
  }
  const redirectUri = `${getBaseUrl(req)}/api/auth/google/callback`;
  const url = `https://accounts.google.com/o/oauth2/v2/auth?client_id=${process.env.GOOGLE_CLIENT_ID}&redirect_uri=${encodeURIComponent(redirectUri)}&response_type=code&scope=email%20profile&prompt=select_account`;
  res.json({ url });
});


router.get(['/auth/google/callback', '/auth/google/callback/'], async (req, res) => {
  const errorParam = (req.query.error as string) || (req.query.error_description as string);
  if (errorParam) {
    const errorMsg = req.query.error === 'access_denied'
      ? 'You cancelled Google sign-in. Please try again.'
      : (req.query.error_description as string || errorParam || 'Google authentication failed');
    const err = encodeURIComponent(errorMsg);
    return res.send(`
      <html>
        <body>
          <script>
            if (window.opener && window.opener !== window) {
              window.opener.postMessage({ type: 'OAUTH_AUTH_ERROR', error: '${err}' }, '*');
              window.close();
            } else {
              window.location.href = '/auth/callback?error=${err}';
            }
          </script>
          <p>Authentication cancelled. This window should close automatically.</p>
        </body>
      </html>
    `);
  }

  const code = req.query.code as string;
  if (!code) {
    const err = encodeURIComponent('No authorization code provided by Google. Please retry.');
    return res.send(`
      <html>
        <body>
          <script>
            if (window.opener && window.opener !== window) {
              window.opener.postMessage({ type: 'OAUTH_AUTH_ERROR', error: '${err}' }, '*');
              window.close();
            } else {
              window.location.href = '/auth/callback?error=${err}';
            }
          </script>
          <p>No authorization code received. This window should close automatically.</p>
        </body>
      </html>
    `);
  }

  try {
    const redirectUri = `${getBaseUrl(req)}/api/auth/google/callback`;
    // 1. Get tokens
    const tokenResponse = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: process.env.GOOGLE_CLIENT_ID || '',
        client_secret: process.env.GOOGLE_CLIENT_SECRET || '',
        code,
        grant_type: 'authorization_code',
        redirect_uri: redirectUri,
      }),
    });
    const tokenData = await tokenResponse.json();
    if (tokenData.error) throw new Error(tokenData.error_description || tokenData.error);

    // 2. Get user info
    const userResponse = await fetch('https://www.googleapis.com/oauth2/v2/userinfo', {
      headers: { 'Authorization': `Bearer ${tokenData.access_token}` },
    });
    const userData = await userResponse.json();
    
    if (!userData.email) throw new Error('No email found from Google');

    // 3. Upsert user
    let user = await db.query.users.findFirst({ where: eq(users.email, userData.email) });
    if (!user) {
      [user] = await db.insert(users).values({
        email: userData.email,
        name: userData.name,
        avatarUrl: userData.picture,
      }).returning();
    }

    // Check account mapping
    const existingAccount = await db.query.accounts.findFirst({
      where: (accounts, { eq, and }) =>
        and(eq(accounts.provider, 'google'), eq(accounts.providerAccountId, String(userData.id)))
    });

    if (!existingAccount) {
      await db.insert(accounts).values({
        userId: user.id,
        provider: 'google',
        providerAccountId: String(userData.id),
        accessToken: tokenData.access_token,
      });
    }

    const token = await signControllerJwt({ id: user.id, email: user.email, role: user.role || 'USER' }, '7d');

    // Send success message to parent window and close popup
    res.send(`
      <html>
        <body>
          <script>
            if (window.opener && window.opener !== window) {
              window.opener.postMessage({ type: 'OAUTH_AUTH_SUCCESS', token: '${token}' }, '*');
              window.close();
            } else {
              window.location.href = '/auth/callback?token=${token}';
            }
          </script>
          <p>Authentication successful. This window should close automatically.</p>
        </body>
      </html>
    `);
  } catch (e: any) {
    console.error('Google oauth error:', e);
    const errMessage = e.cause ? e.cause.message : e.message;
    const err = encodeURIComponent(errMessage);
    res.send(`
      <html>
        <body>
          <script>
            if (window.opener && window.opener !== window) {
              window.opener.postMessage({ type: 'OAUTH_AUTH_ERROR', error: '${err}' }, '*');
              window.close();
            } else {
              window.location.href = '/auth/callback?error=${err}';
            }
          </script>
          <p>Authentication failed. This window should close automatically.</p>
        </body>
      </html>
    `);
  }
});
