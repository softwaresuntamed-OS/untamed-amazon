const apiBase = 'https://services.leadconnectorhq.com';
const reservationTag = 'hileia-pre-reserva-recebida';
const states = new Set('AC AL AP AM BA CE DF ES GO MA MT MS MG PA PB PR PE PI RJ RN RS RO RR SC SP SE TO'.split(' '));
const fieldLimits = {
  fullName: 120, email: 254, phone: 24, cpf: 14, postalCode: 9, street: 120,
  number: 16, complement: 80, neighborhood: 80, city: 80, state: 2,
};
const requiredLabels = {
  fullName: 'seu nome completo', email: 'seu e-mail', phone: 'seu telefone',
  cpf: 'seu CPF', postalCode: 'seu CEP', street: 'a rua ou avenida', number: 'o número',
  neighborhood: 'o bairro', city: 'a cidade', state: 'o estado',
};

function json(body, status = 200) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

function validCpf(cpf) {
  if (!/^\d{11}$/.test(cpf) || /^(\d)\1+$/.test(cpf)) return false;

  for (const length of [9, 10]) {
    const sum = [...cpf.slice(0, length)].reduce(
      (total, digit, index) => total + Number(digit) * (length + 1 - index), 0,
    );
    if ((sum * 10 % 11) % 10 !== Number(cpf[length])) return false;
  }
  return true;
}

function validate(payload) {
  const values = {};
  for (const [field, maxLength] of Object.entries(fieldLimits)) {
    const value = typeof payload[field] === 'string' ? payload[field].trim() : '';
    if (value.length > maxLength || (!value && field !== 'complement')) {
      return { field, message: requiredLabels[field]
        ? `Confira ${requiredLabels[field]}.`
        : 'O complemento deve ter até 80 caracteres.' };
    }
    values[field] = value;
  }

  const nameParts = values.fullName.split(/\s+/);
  if (nameParts.length < 2) return { field: 'fullName', message: 'Informe seu nome e sobrenome.' };
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(values.email)) {
    return { field: 'email', message: 'Informe um e-mail válido.' };
  }

  const digits = (value) => value.replace(/\D/g, '');
  const cpf = digits(values.cpf);
  if (!/^[\d.\-\s]+$/.test(values.cpf) || !validCpf(cpf)) {
    return { field: 'cpf', message: 'Confira os 11 dígitos do CPF.' };
  }

  const phoneDigits = digits(values.phone);
  const nationalNumber = phoneDigits.length > 11 && phoneDigits.startsWith('55')
    ? phoneDigits.slice(2)
    : phoneDigits;
  if (!/^\+?[\d().\-\s]+$/.test(values.phone) || !/^[1-9]\d[2-9]\d{7,8}$/.test(nationalNumber)) {
    return { field: 'phone', message: 'Informe um telefone brasileiro com DDD.' };
  }

  const postalCode = digits(values.postalCode);
  if (!/^\d{5}-?\d{3}$/.test(values.postalCode)) {
    return { field: 'postalCode', message: 'Informe um CEP com 8 dígitos.' };
  }
  if (!states.has(values.state)) return { field: 'state', message: 'Selecione um estado.' };

  return {
    firstName: nameParts[0],
    lastName: nameParts.slice(1).join(' '),
    email: values.email.toLowerCase(),
    phone: `+55${nationalNumber}`,
    address1: [`${values.street}, ${values.number}`, values.complement, values.neighborhood].filter(Boolean).join(' · '),
    city: values.city,
    state: values.state,
    postalCode: `${postalCode.slice(0, 5)}-${postalCode.slice(5)}`,
    cpf,
  };
}

function ghlRequest(path, body, token) {
  return fetch(`${apiBase}${path}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      Version: 'v3',
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(8000),
  });
}

export default {
  async fetch(request) {
    if (request.method !== 'POST') {
      return Response.json({ message: 'Método não permitido.' }, {
        status: 405, headers: { Allow: 'POST', 'Cache-Control': 'no-store' },
      });
    }

    const origin = request.headers.get('origin');
    if (origin !== new URL(request.url).origin) {
      return json({ message: 'Abra a página de pré-reserva para enviar seus dados.' }, 403);
    }
    if (request.headers.get('content-type')?.split(';')[0].toLowerCase() !== 'application/json') {
      return json({ message: 'Formato de envio inválido.' }, 415);
    }

    let payload;
    try {
      if (Number(request.headers.get('content-length')) > 8192) return json({ message: 'Envio muito grande.' }, 413);
      const body = await request.text();
      if (Buffer.byteLength(body) > 8192) return json({ message: 'Envio muito grande.' }, 413);
      payload = JSON.parse(body);
    } catch {
      return json({ message: 'Formato de envio inválido.' }, 400);
    }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      return json({ message: 'Formato de envio inválido.' }, 400);
    }
    if (payload.website) return json({ message: 'Não foi possível validar o envio.' }, 422);

    const input = validate(payload);
    if ('field' in input) return json(input, 422);

    const { GHL_PRIVATE_TOKEN, GHL_LOCATION_ID, GHL_CPF_FIELD_ID } = process.env;
    if (![GHL_PRIVATE_TOKEN, GHL_LOCATION_ID, GHL_CPF_FIELD_ID].every((value) => value?.trim())) {
      console.error('HILEIA pre-reserva: faltam variáveis de integração.');
      return json({ message: 'O formulário está indisponível no momento. Tente mais tarde.' }, 503);
    }

    try {
      const { cpf, ...contact } = input;
      const saved = await ghlRequest('/contacts/upsert', {
        ...contact,
        locationId: GHL_LOCATION_ID.trim(),
        country: 'BR',
        source: 'HILEIA | Pré-reserva',
        customFields: [{ id: GHL_CPF_FIELD_ID.trim(), fieldValue: cpf }],
      }, GHL_PRIVATE_TOKEN.trim());

      if (!saved.ok) {
        console.error('HILEIA pre-reserva: falha ao salvar contato', saved.status);
        return json({ message: 'Não conseguimos registrar seus dados agora. Tente novamente.' }, 502);
      }

      const contactId = (await saved.json()).contact?.id;
      if (!contactId) throw new Error('GHL não retornou o ID do contato.');

      const tagged = await ghlRequest(`/contacts/${encodeURIComponent(contactId)}/tags`, {
        tags: [reservationTag],
      }, GHL_PRIVATE_TOKEN.trim());
      if (!tagged.ok) {
        console.error('HILEIA pre-reserva: falha ao aplicar tag', tagged.status);
        return json({ message: 'Não conseguimos concluir o envio agora. Tente novamente.' }, 502);
      }

      return json({ ok: true });
    } catch {
      console.error('HILEIA pre-reserva: integração não respondeu como esperado.');
      return json({ message: 'Não conseguimos concluir o envio agora. Tente novamente.' }, 502);
    }
  },
};
