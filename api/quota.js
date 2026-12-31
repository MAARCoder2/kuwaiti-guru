import { verifyFirebaseRequest } from './_lib/auth.js';
import { getQuotaStatus, isQuotaStoreConfigured, FREE_TURNS_LIMIT } from './_lib/quota.js';

export default async function handler(req, res) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  let user;
  try {
    user = await verifyFirebaseRequest(req);
  } catch (err) {
    return res.status(err.statusCode || 401).json({ error: err.message || 'Unauthorized' });
  }

  if (!isQuotaStoreConfigured()) {
    return res.status(503).json({
      error: 'QUOTA_STORE_NOT_CONFIGURED',
      message: 'Upstash Redis environment variables are not configured on this server.',
      freeTurnsLimit: FREE_TURNS_LIMIT,
      role: user.role,
    });
  }

  try {
    const quota = await getQuotaStatus(user.uid);
    return res.status(200).json({
      ok: true,
      ...quota,
      role: user.role,
    });
  } catch (err) {
    return res.status(err.statusCode || 503).json({
      error: err.message || 'Quota lookup failed',
    });
  }
}
