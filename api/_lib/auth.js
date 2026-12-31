import { createRemoteJWKSet, jwtVerify } from 'jose';

const FIREBASE_PROJECT_ID = process.env.FIREBASE_PROJECT_ID || 'fresh-rush-6cf5x';
const ISSUER = `https://securetoken.google.com/${FIREBASE_PROJECT_ID}`;
const JWKS_URL = new URL(
  'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com'
);

// Cached remote JWKS fetcher (automatically handles key rotation & requires ZERO private key JSON!)
const firebaseJWKS = createRemoteJWKSet(JWKS_URL);

function getAdminEmails() {
  return new Set(
    String(process.env.ADMIN_EMAILS || '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)
  );
}

/**
 * Verifies a Firebase Auth ID token using Google's public JWKS.
 * Checks issuer, audience, expiry, and non-empty sub (uid).
 * Returns { uid, email, role } or throws an Error with statusCode=401.
 */
export async function verifyFirebaseRequest(req) {
  const authHeader = String(req?.headers?.authorization || req?.headers?.Authorization || '');
  if (!authHeader.startsWith('Bearer ')) {
    const err = new Error('Missing Bearer token');
    err.statusCode = 401;
    throw err;
  }

  const idToken = authHeader.slice(7).trim();
  if (!idToken || idToken.length < 20) {
    const err = new Error('Invalid Bearer token');
    err.statusCode = 401;
    throw err;
  }

  try {
    const { payload } = await jwtVerify(idToken, firebaseJWKS, {
      issuer: ISSUER,
      audience: FIREBASE_PROJECT_ID,
    });

    const uid = typeof payload.sub === 'string' ? payload.sub.trim() : '';
    if (!uid) {
      throw new Error('Missing subject (uid)');
    }

    const email = typeof payload.email === 'string' ? payload.email.trim().toLowerCase() : '';
    const adminEmails = getAdminEmails();
    const role = email && adminEmails.has(email) ? 'admin' : 'learner';

    return { uid, email, role };
  } catch (verifyErr) {
    const err = new Error(`Unauthorized: ${verifyErr.message || 'Invalid Firebase token'}`);
    err.statusCode = 401;
    throw err;
  }
}

export function extractByoGeminiKey(req) {
  const raw = String(req?.headers?.['x-gemini-api-key'] || '').trim();
  return raw.length >= 16 && raw.length <= 200 ? raw : '';
}
