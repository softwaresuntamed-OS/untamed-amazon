(() => {
  const form = document.querySelector('#hileia-form');
  const status = document.querySelector('#hileia-status');
  const button = form.querySelector('button');
  const country = form.elements.country;
  const regionNames = new Intl.DisplayNames(['pt-BR'], { type: 'region' });
  const codes = 'AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW'.split(' ');
  codes.map(code => [regionNames.of(code), code])
    .sort(([a], [b]) => a.localeCompare(b, 'pt-BR'))
    .forEach(([name, code]) => country.add(new Option(name, code)));

  const url = new URL(location.href);
  const attribution = Object.fromEntries(
    ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'utm_id', 'gclid', 'fbclid', 'msclkid']
      .filter(key => url.searchParams.get(key))
      .map(key => [key, url.searchParams.get(key).slice(0, 300)])
  );
  attribution.landing = url.origin + url.pathname;
  if (document.referrer) {
    const referrer = new URL(document.referrer);
    if (/^https?:$/.test(referrer.protocol)) attribution.referrer = referrer.origin + referrer.pathname;
  }

  function show(message, error = false) {
    status.textContent = message;
    status.dataset.error = String(error);
  }

  const config = location.protocol === 'file:' ? Promise.resolve() : fetch('/api/hileia-lead', { cache: 'no-store' })
    .then(async response => {
      if (!response.ok) throw new Error();
      const settings = await response.json();
      if (!settings.live) document.querySelector('#hileia-mode').textContent = 'Prévia · envio simulado.';
    })
    .then(() => true, () => {
      document.querySelector('#hileia-mode').textContent = 'Envio temporariamente indisponível.';
      return false;
    });

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (button.disabled) return;
    const data = new FormData(form);
    const payload = Object.fromEntries(data);
    payload.interests = data.getAll('interests');
    payload.attribution = attribution;
    if (!payload.firstName.trim()) {
      show('Preencha seu nome para continuar.', true);
      form.elements.firstName.focus();
      return;
    }
    const digits = payload.phone.replace(/\D/g, '');
    const international = payload.phone.trim().startsWith('+');
    if (!/^[+() .\d-]+$/.test(payload.phone.trim()) || payload.phone.trim().slice(1).includes('+') ||
        !(international ? /^[1-9]\d{7,14}$/.test(digits) : (!payload.country || payload.country === 'BR') && /^\d{10,11}$/.test(digits))) {
      show('Confira o telefone. Use DDD no Brasil ou + e o código do país.', true);
      form.elements.phone.focus();
      return;
    }

    button.disabled = true;
    try {
      const ready = await config;
      if (location.protocol === 'file:') {
        show('Envio simulado. Nenhum dado foi encaminhado.');
        return;
      }
      if (!ready) throw new Error();
      show('Enviando…');
      const response = await fetch(form.action, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const result = await response.json();
      if (!response.ok) {
        show(result.message || 'Não foi possível confirmar o envio. Tente novamente.', true);
        return;
      }
      show(result.preview ? 'Envio simulado. Nenhum dado foi encaminhado.' : 'Recebemos seu interesse. Nossa equipe entrará em contato.');
      if (!result.preview) form.reset();
    } catch {
      show('Não foi possível confirmar o envio. Tente novamente em instantes.', true);
    } finally {
      button.disabled = false;
    }
  });
})();
