import { timingSafeEqual } from 'node:crypto';

const highLevelOrigin = 'https://services.leadconnectorhq.com';

function authenticated(header, secret) {
  if (typeof header !== 'string') return false;
  const actual = Buffer.from(header);
  const expected = Buffer.from('Bearer ' + secret);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

async function request(url, options) {
  const response = await fetch(url, {
    ...options,
    redirect: 'error',
    signal: AbortSignal.timeout(8000)
  });
  if (!response.ok) throw new Error('Upstream request failed: ' + response.status);
  return response.json();
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'method_not_allowed' });
  }
  const {
    HILEIA_INVOICE_WEBHOOK_SECRET: secret,
    HILEIA_INVOICE_GHL_TOKEN: token,
    HILEIA_GHL_LOCATION_ID: locationId,
    HILEIA_INVOICE_QA_CONTACT_ID: qaContactId,
    HILEIA_INVOICE_LIVE: liveSetting,
    HILEIA_REDIS_KV_REST_API_URL: redisUrl,
    HILEIA_REDIS_KV_REST_API_TOKEN: redisToken
  } = process.env;
  const live = liveSetting === 'true';
  if (!secret || !token || !locationId || !redisUrl?.startsWith('https://') ||
      !redisToken || (!live && !qaContactId)) {
    return res.status(503).json({ error: 'not_configured' });
  }
  if (!authenticated(req.headers.authorization, secret)) {
    return res.status(401).json({ error: 'unauthorized' });
  }
  const { contactId, estimateNumber } = req.body ?? {};
  if (typeof contactId !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(contactId) ||
      typeof estimateNumber !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(estimateNumber)) {
    return res.status(400).json({ error: 'invalid_event' });
  }
  if (!live && contactId !== qaContactId) {
    return res.status(403).json({ error: 'test_contact_only' });
  }

  const ghlHeaders = {
    Authorization: 'Bearer ' + token,
    Version: 'v3',
    'Content-Type': 'application/json'
  };
  const redis = async command => {
    const data = await request(redisUrl, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + redisToken, 'Content-Type': 'application/json' },
      body: JSON.stringify(command)
    });
    if (!Object.hasOwn(data, 'result')) throw new Error('Ledger command failed');
    return data.result;
  };

  let claimed = false;
  try {
    const matches = [];
    const limit = 50;
    for (let offset = 0; ; offset += limit) {
      const query = new URLSearchParams({
        altId: locationId, altType: 'location', status: 'accepted', contactId, limit, offset
      });
      const page = await request(highLevelOrigin + '/invoices/estimate/list?' + query, {
        headers: ghlHeaders
      });
      if (!Array.isArray(page.estimates) || !Number.isInteger(page.total)) {
        throw new Error('Invalid estimate list');
      }
      for (const estimate of page.estimates) {
        const number = String(estimate.estimateNumber ?? '');
        const formatted = (estimate.estimateNumberPrefix ?? '') + number;
        if (estimate.altId === locationId && estimate.contactDetails?.id === contactId &&
            estimate.estimateStatus === 'accepted' && estimate.liveMode === live &&
            !estimate.deleted && number && [number, formatted].includes(estimateNumber)) {
          matches.push(estimate);
        }
      }
      if (offset + limit >= page.total) break;
      if (offset >= 950) throw new Error('Estimate lookup exceeded page limit');
    }

    if (matches.length !== 1) {
      return res.status(409).json({ error: 'estimate_not_unique' });
    }
    const [estimate] = matches;
    if (typeof estimate._id !== 'string' || !/^[a-z\d]{24}$/i.test(estimate._id)) {
      throw new Error('Invalid estimate ID');
    }

    // Keep the claim if the upstream write is ambiguous. Reconcile it before retrying.
    const key = ['hileia', 'invoice-draft', locationId, estimate._id].join(':');
    const claim = await redis(['SET', key, 'pending', 'NX']);
    if (claim === null) {
      const existing = await redis(['GET', key]);
      if (typeof existing === 'string' && existing.startsWith('draft:')) {
        return res.status(200).json({ status: 'draft', duplicate: true });
      }
      return res.status(409).json({ error: 'conversion_pending_review' });
    }
    if (claim !== 'OK') throw new Error('Invalid ledger response');
    claimed = true;

    const { invoice } = await request(
      highLevelOrigin + '/invoices/estimate/' + estimate._id + '/invoice',
      {
        method: 'POST',
        headers: ghlHeaders,
        body: JSON.stringify({ altId: locationId, altType: 'location', markAsInvoiced: false, version: 'v2' })
      }
    );
    if (!invoice?._id || invoice.status !== 'draft' || invoice.amountPaid !== 0 ||
        invoice.liveMode !== live || invoice.total !== estimate.total ||
        invoice.currency !== estimate.currency) {
      throw new Error('Unexpected invoice result');
    }
    if (await redis(['SET', key, 'draft:' + invoice._id, 'XX']) !== 'OK') {
      throw new Error('Could not record invoice');
    }
    return res.status(201).json({ status: 'draft' });
  } catch (error) {
    console.error('HILEIA invoice draft:', error.message);
    return res.status(502).json({ error: claimed ? 'conversion_pending_review' : 'lookup_unavailable' });
  }
}
