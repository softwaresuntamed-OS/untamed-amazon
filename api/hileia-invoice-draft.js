import { timingSafeEqual } from 'node:crypto';

const highLevelOrigin = 'https://services.leadconnectorhq.com';
const pipelineId = 'rhh6MKymaDlUzyyxBOE7';
const acceptedStage = '66a83a54-0554-4e57-b695-c6144e6161b2';
const billingStage = '85454ccb-f111-43de-b8f7-3b9bd2939344';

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
    HILEIA_REDIS_KV_REST_API_URL: redisUrl,
    HILEIA_REDIS_KV_REST_API_TOKEN: redisToken
  } = process.env;
  if (!secret || !token || !locationId || !redisUrl?.startsWith('https://') ||
      !redisToken || !qaContactId) {
    return res.status(503).json({ error: 'not_configured' });
  }
  if (!authenticated(req.headers.authorization, secret)) {
    return res.status(401).json({ error: 'unauthorized' });
  }
  const { contactId, opportunityId } = req.body ?? {};
  if (typeof contactId !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(contactId) ||
      typeof opportunityId !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(opportunityId)) {
    return res.status(400).json({ error: 'invalid_event' });
  }
  if (contactId !== qaContactId) {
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

  const opportunityUrl = highLevelOrigin + '/opportunities/' + encodeURIComponent(opportunityId);
  async function getOpportunity() {
    const { opportunity } = await request(opportunityUrl, { headers: ghlHeaders });
    if (opportunity?.id !== opportunityId || opportunity.contactId !== contactId ||
        opportunity.pipelineId !== pipelineId) {
      throw new Error('Unexpected opportunity');
    }
    return opportunity;
  }

  async function advanceOpportunity() {
    const opportunity = await getOpportunity();
    if (opportunity.pipelineStageId === billingStage) return;
    if (opportunity.pipelineStageId !== acceptedStage || opportunity.status !== 'open') {
      throw new Error('Opportunity is no longer in the accepted stage');
    }
    const result = await request(opportunityUrl, {
      method: 'PUT',
      headers: ghlHeaders,
      body: JSON.stringify({ pipelineStageId: billingStage })
    });
    if (result.opportunity?.pipelineStageId !== billingStage) {
      throw new Error('Could not confirm the new opportunity stage');
    }
  }

  let draftRecorded = false;
  let claimed = false;
  try {
    const opportunity = await getOpportunity();
    if (opportunity.status !== 'open' ||
        ![acceptedStage, billingStage].includes(opportunity.pipelineStageId)) {
      return res.status(409).json({ error: 'unexpected_opportunity_stage' });
    }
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
        if (estimate.altId === locationId && estimate.contactDetails?.id === contactId &&
            estimate.estimateStatus === 'accepted' && estimate.liveMode === false &&
            !estimate.deleted && estimate.opportunityDetails?.opportunityId === opportunityId) {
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
    const claim = opportunity.pipelineStageId === acceptedStage
      ? await redis(['SET', key, 'pending', 'NX'])
      : null;
    if (claim === null) {
      const existing = await redis(['GET', key]);
      if (typeof existing === 'string' && existing.startsWith('draft:')) {
        draftRecorded = true;
        await advanceOpportunity();
        return res.status(200).json({ status: 'draft', duplicate: true, stage: 'awaiting_billing' });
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
        invoice.liveMode !== false || invoice.total !== estimate.total ||
        invoice.currency !== estimate.currency) {
      throw new Error('Unexpected invoice result');
    }
    if (await redis(['SET', key, 'draft:' + invoice._id, 'XX']) !== 'OK') {
      throw new Error('Could not record invoice');
    }
    draftRecorded = true;
    await advanceOpportunity();
    return res.status(201).json({ status: 'draft', stage: 'awaiting_billing' });
  } catch (error) {
    console.error('HILEIA invoice draft:', error.message);
    const issue = draftRecorded ? 'stage_update_pending'
      : claimed ? 'conversion_pending_review'
      : 'lookup_unavailable';
    return res.status(502).json({ error: issue });
  }
}
