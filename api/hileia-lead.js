const originName = 'UA | HILEIA | LEAD | CRUISE 2027';
const originalFormId = 'OmC7yt6EZCrq64iETr5f';
const allowedInterests = ['Conexão com a natureza', 'Descanso', 'Novas experiências'];
const attributionKeys = [
  'utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term',
  'utm_id', 'gclid', 'fbclid', 'msclkid', 'landing', 'referrer'
];

function httpsUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && !url.username && !url.password) return url;
  } catch {
    // A missing or malformed URL leaves live mode disabled.
  }
  return null;
}

function settings() {
  const env = process.env;
  const canonicalOrigin = httpsUrl(env.HILEIA_ORIGIN)?.origin;
  const requested = env.VERCEL_ENV === 'production' && env.HILEIA_LIVE === 'true';
  const live = Boolean(requested &&
    canonicalOrigin && env.HILEIA_GHL_TOKEN && env.HILEIA_GHL_LOCATION_ID &&
    env.HILEIA_GHL_INTERESTS_FIELD_ID && env.HILEIA_GHL_ATTRIBUTION_FIELD_ID &&
    env.HILEIA_GHL_WORKFLOW_TAG &&
    env.HILEIA_GHL_INTERESTS_FIELD_ID !== env.HILEIA_GHL_ATTRIBUTION_FIELD_ID);
  return { canonicalOrigin, live, unavailable: requested && !live };
}

function validate(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const contact = {};
  for (const [key, max] of Object.entries({ firstName: 80, lastName: 80, city: 100, country: 2, email: 254, phone: 30 })) {
    const value = body[key] ?? '';
    if (typeof value !== 'string' || value.length > max || /[\u0000-\u001f\u007f]/.test(value)) return null;
    if (value.trim()) contact[key] = value.trim();
  }
  if (!contact.firstName) return null;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact.email ?? '')) return null;
  contact.email = contact.email.toLowerCase();
  if (contact.country && !/^[A-Z]{2}$/.test(contact.country)) return null;
  const rawPhone = contact.phone ?? '';
  if (!/^[+() .\d-]+$/.test(rawPhone) || rawPhone.slice(1).includes('+')) return null;
  const digits = rawPhone.replace(/\D/g, '');
  if (rawPhone.startsWith('+') && /^[1-9]\d{7,14}$/.test(digits)) {
    contact.phone = '+' + digits;
  } else if (!rawPhone.startsWith('+') && (!contact.country || contact.country === 'BR') && /^\d{10,11}$/.test(digits)) {
    contact.phone = '+55' + digits;
  } else {
    return null;
  }
  if (!Array.isArray(body.interests) || body.interests.length > 3 ||
      body.interests.some(value => !allowedInterests.includes(value))) return null;
  const interests = allowedInterests.filter(value => body.interests.includes(value));
  const attribution = {};
  for (const key of attributionKeys) {
    const value = body.attribution?.[key];
    if (typeof value !== 'string' || !value.trim()) continue;
    if (key === 'landing' || key === 'referrer') {
      try {
        const url = new URL(value);
        if (/^https?:$/.test(url.protocol)) attribution[key] = (url.origin + url.pathname).slice(0, 500);
      } catch {
        continue;
      }
    } else {
      attribution[key] = value.trim().slice(0, 300);
    }
  }
  return { contact, interests, attribution };
}

async function ghl(path, payload) {
  const response = await fetch('https://services.leadconnectorhq.com' + path, {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + process.env.HILEIA_GHL_TOKEN,
      Version: 'v3',
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(payload),
    redirect: 'error',
    signal: AbortSignal.timeout(7000)
  });
  if (!response.ok) {
    console.error('HILEIA HighLevel upstream status', response.status);
    throw new Error('HighLevel write failed');
  }
  return response.json();
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  const config = settings();
  if (config.unavailable && ['GET', 'POST'].includes(req.method)) {
    return res.status(503).json({ message: 'O formulário está temporariamente indisponível.' });
  }
  if (req.method === 'GET') {
    return res.status(200).json({ live: config.live });
  }
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'GET, POST');
    return res.status(405).json({ message: 'Método indisponível.' });
  }
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] ?? '')) {
    return res.status(415).json({ message: 'Formato de envio inválido.' });
  }
  if (Number(req.headers['content-length']) > 8192 || Buffer.byteLength(JSON.stringify(req.body ?? null)) > 8192) {
    return res.status(413).json({ message: 'Envio acima do tamanho permitido.' });
  }
  const lead = validate(req.body);
  if (!lead || req.body.website) {
    return res.status(400).json({ message: 'Confira o nome, o e-mail, o telefone e os demais campos.' });
  }
  if (!config.live) return res.status(200).json({ preview: true });
  if (req.headers.origin !== config.canonicalOrigin) {
    return res.status(403).json({ message: 'Envie seus dados pela página oficial da HILEIA.' });
  }
  try {
    const env = process.env;
    const customFields = [{
      id: env.HILEIA_GHL_ATTRIBUTION_FIELD_ID,
      fieldValue: JSON.stringify({ ...lead.attribution, source: originName, originalFormId })
    }];
    if (lead.interests.length) {
      customFields.push({ id: env.HILEIA_GHL_INTERESTS_FIELD_ID, fieldValue: lead.interests });
    }
    const { contact } = await ghl('/contacts/upsert', {
      ...lead.contact,
      locationId: env.HILEIA_GHL_LOCATION_ID,
      createNewIfDuplicateAllowed: false,
      source: originName,
      customFields
    });
    if (!contact?.id) throw new Error('Missing contact id');
    await ghl('/contacts/' + encodeURIComponent(contact.id) + '/tags', { tags: [env.HILEIA_GHL_WORKFLOW_TAG] });
    return res.status(200).json({ ok: true });
  } catch {
    return res.status(502).json({ message: 'Não foi possível confirmar o envio. Tente novamente em instantes.' });
  }
}
