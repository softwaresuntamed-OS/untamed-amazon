const form = document.querySelector('.form');
const button = form.querySelector('button');
const status = document.querySelector('#form-status');
const title = document.querySelector('#title');
const description = document.querySelector('header p');
const success = document.querySelector('#success');

form.hidden = false;
form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (button.disabled) return;

  form.querySelector('[aria-invalid]')?.removeAttribute('aria-invalid');
  button.disabled = true;
  status.classList.remove('error');
  status.textContent = 'Enviando…';

  try {
    const response = await fetch(form.action, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(Object.fromEntries(new FormData(form))),
    });
    const result = await response.json();
    if (!response.ok || result.ok !== true) {
      status.classList.add('error');
      status.textContent = result.message || 'Não foi possível enviar agora. Tente novamente.';
      const field = result.field ? form.elements.namedItem(result.field) : null;
      if (field instanceof HTMLElement) {
        field.setAttribute('aria-invalid', 'true');
        field.focus();
      }
      return;
    }

    form.reset();
    form.hidden = true;
    title.textContent = 'Recebemos seus dados';
    description.hidden = true;
    success.hidden = false;
    success.focus();
    title.scrollIntoView({ block: 'start' });
  } catch {
    status.classList.add('error');
    status.textContent = 'Não foi possível enviar agora. Tente novamente.';
  } finally {
    button.disabled = false;
  }
});
