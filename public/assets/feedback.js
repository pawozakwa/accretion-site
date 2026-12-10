(() => {
  'use strict';
  // Scrub before parsing, DOM work, or any request, including malformed links.
  const fragment = location.hash;
  let scrubbed = false;
  try {
    history.replaceState(null, '', location.pathname + location.search);
    scrubbed = true;
  } catch (_) { /* Never exchange a code if the URL could not be scrubbed. */ }

  const pl = (navigator.language || '').toLowerCase().startsWith('pl');
  document.documentElement.lang = pl ? 'pl' : 'en';
  const copy = {
    title: ['Player feedback', 'Opinie graczy'],
    intro: ['Report a bug, leave a note, or suggest an idea. No account required.', 'Zgłoś błąd, zostaw uwagę lub zaproponuj pomysł. Konto nie jest wymagane.'],
    category: ['Category', 'Kategoria'], bug: ['Bug', 'Błąd'], note: ['Note', 'Uwaga'], idea: ['Idea', 'Pomysł'],
    description: ['Description', 'Opis'], contact: ['Contact (optional)', 'Kontakt (opcjonalnie)'],
    descriptionHelp: ['Up to 4,000 characters. Explain what happened and how to reproduce it. Do not include passwords or private information.', 'Do 4000 znaków. Opisz, co się stało i jak odtworzyć problem. Nie podawaj haseł ani prywatnych informacji.'],
    contactHelp: ['Email or another way to reply, up to 160 characters. Leave blank if you do not need a reply.', 'Email lub inny sposób kontaktu, do 160 znaków. Zostaw puste, jeśli nie potrzebujesz odpowiedzi.'],
    attachment: ['Game data', 'Dane gry'],
    transferred: ['The game already transferred this preview. Send adds only the selected data to your ticket.', 'Gra już przekazała dane do podglądu. Przycisk Wyślij dołączy do zgłoszenia tylko wybrane dane.'],
    includeContext: ['Attach the game data shown below', 'Dołącz pokazane poniżej dane gry'],
    nickname: ['Nickname (editable; leave blank to remove)', 'Pseudonim (możesz zmienić lub wyczyścić)'],
    includeDiagnostics: ['Also attach the diagnostic events shown below (optional)', 'Dołącz także pokazane poniżej zdarzenia diagnostyczne (opcjonalnie)'],
    diagnosticsHelp: ['Only event types and time offsets, not full logs.', 'Tylko typy zdarzeń i czas od ich wystąpienia, bez pełnych logów.'],
    privacy: ['Your ticket contains your form and selected attachments. This form does not use cookies or browser storage.', 'Zgłoszenie zawiera formularz i wybrane załączniki. Ten formularz nie używa ciasteczek ani pamięci przeglądarki.'],
    support: ['Support', 'Pomoc'], privacyLink: ['Privacy policy', 'Polityka prywatności'], send: ['Send', 'Wyślij'],
    retry: ['Retry sending', 'Ponów wysyłanie'], sending: ['Sending…', 'Wysyłanie…'],
    loading: ['Loading optional game data. You can already write or send without it.', 'Wczytywanie opcjonalnych danych gry. Możesz już pisać lub wysłać bez nich.'],
    unavailable: ['Game data could not be loaded. You can still send feedback without it.', 'Nie udało się wczytać danych gry. Nadal możesz wysłać formularz bez nich.'],
    ready: ['Review the attached data below. Uncheck the attachment to send without any game data.', 'Sprawdź dane poniżej. Odznacz załącznik, aby wysłać bez danych gry.'],
    manual: ['Game data omitted. Your feedback can be sent without it.', 'Pominięto dane gry. Możesz wysłać formularz bez nich.'],
    detached: ['The game attachment expired or is unavailable. It has been removed. Choose Send without game data to resend the same report.', 'Załącznik gry wygasł lub jest niedostępny. Został usunięty. Wybierz Wyślij bez danych gry, aby ponowić to samo zgłoszenie.'],
    sendManual: ['Send without game data', 'Wyślij bez danych gry'],
    rate: ['Too many requests. Your report is preserved. Wait a moment, then choose Retry sending.', 'Zbyt wiele zgłoszeń. Treść została zachowana. Poczekaj chwilę i wybierz Ponów wysyłanie.'],
    failed: ['Could not confirm delivery. Your report is preserved. Retry sends the same report safely, without creating an accidental duplicate.', 'Nie udało się potwierdzić wysłania. Treść została zachowana. Ponowienie wyśle to samo zgłoszenie bez przypadkowego duplikatu.'],
    success: ['Thank you. Your ticket number: ', 'Dziękujemy. Numer zgłoszenia: '],
    invalid: ['Please enter a description (1–4,000 characters) and check the field limits.', 'Wpisz opis (1–4000 znaków) i sprawdź limity pól.'],
    invalidNickname: ['Check the nickname: up to 64 characters, no control characters.', 'Sprawdź pseudonim: do 64 znaków, bez znaków sterujących.'],
    invalidContact: ['Check the contact: up to 160 characters, no control characters.', 'Sprawdź kontakt: do 160 znaków, bez znaków sterujących.'],
    unsupported: ['This browser cannot send securely. Please use Support below.', 'Ta przeglądarka nie może bezpiecznie wysłać formularza. Skorzystaj z Pomocy poniżej.']
  };
  const t = key => copy[key][pl ? 1 : 0];
  document.querySelectorAll('[data-i18n]').forEach(node => { node.textContent = t(node.dataset.i18n); });
  document.title = t('title') + ' | ACCRETION';
  const $ = id => document.getElementById('feedback-' + id);
  const form = $('form'), fields = $('fields'), submit = $('submit');
  const status = $('status'), contextStatus = $('context-status');
  let attachmentToken = null, exchangeController = null, contextAllowed = true;
  let busy = false, delivered = false, pending = null;

  async function post(url, body, controller, timeout) {
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      const response = await fetch(url, {
        method: 'POST', credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: controller.signal
      });
      const data = await response.json();
      return { response, data };
    } finally { clearTimeout(timer); }
  }
  function stopContext() {
    contextAllowed = false;
    if (exchangeController) exchangeController.abort();
  }
  function detach() {
    attachmentToken = null;
    $('attachment').hidden = true;
    $('include-diagnostics').checked = false;
  }
  $('include-context').addEventListener('change', () => {
    const included = $('include-context').checked;
    $('context-fields').hidden = !included;
    $('include-diagnostics').checked = false;
    contextStatus.textContent = t(included ? 'ready' : 'manual');
  });

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (busy || delivered) return;
    if (!pending) {
      if (!form.reportValidity() || !$('description').value.trim()) {
        status.textContent = t('invalid');
        return;
      }
      if (!globalThis.crypto || typeof crypto.randomUUID !== 'function') {
        status.textContent = t('unsupported');
        return;
      }
      pending = {
        category: $('category').value, description: $('description').value,
        request_id: crypto.randomUUID()
      };
      if ($('contact').value.trim()) pending.contact = $('contact').value.trim();
      if (attachmentToken && $('include-context').checked) {
        pending.attachment_token = attachmentToken;
        pending.nickname = $('nickname').value;
        if (!$('diagnostics').hidden && $('include-diagnostics').checked) pending.include_diagnostics = true;
      }
    }
    stopContext();
    if (!attachmentToken) contextStatus.textContent = t('manual');
    // Freeze the exact payload after the first attempt; explicit retries reuse its UUID.
    busy = true;
    fields.disabled = true;
    submit.disabled = true;
    submit.textContent = t('sending');
    status.textContent = '';
    try {
      const { response, data } = await post('/api/feedback', pending, new AbortController(), 15000);
      if (response.status === 201 && (typeof data.ticket_number === 'string' || typeof data.ticket_number === 'number')) {
        delivered = true;
        status.textContent = t('success') + String(data.ticket_number);
        submit.hidden = true;
      } else if (response.status === 409 && data.error === 'attachment_unavailable' && pending.attachment_token) {
        delete pending.attachment_token;
        delete pending.nickname;
        delete pending.include_diagnostics;
        detach();
        contextStatus.textContent = t('manual');
        status.textContent = t('detached');
        submit.textContent = t('sendManual');
      } else if (response.status === 400) {
        // A rejected validation request was not accepted; allow correction.
        pending = null;
        fields.disabled = false;
        const field = {invalid_nickname: 'nickname', invalid_contact: 'contact'}[data.error];
        status.textContent = t(field === 'nickname' ? 'invalidNickname' : field === 'contact' ? 'invalidContact' : 'invalid');
        submit.textContent = t('send');
      } else {
        status.textContent = t(response.status === 429 ? 'rate' : 'failed');
        submit.textContent = t('retry');
      }
    } catch (_) {
      status.textContent = t('failed');
      submit.textContent = t('retry');
    } finally {
      busy = false;
      submit.disabled = delivered;
      status.focus();
    }
  });
  fields.disabled = false;
  submit.disabled = false;

  const labels = {
    game_version: ['Game version', 'Wersja gry'], build_number: ['Build', 'Numer kompilacji'],
    protocol_version: ['Protocol version', 'Wersja protokołu'], quest_model: ['Headset model', 'Model gogli'],
    language: ['Language', 'Język'], utc: ['UTC time', 'Czas UTC'], region: ['Region', 'Region'],
    screen: ['Screen', 'Ekran'], mode: ['Mode', 'Tryb'], session_role: ['Session role', 'Rola w sesji'],
    ping_ms: ['Ping (ms)', 'Ping (ms)'], error_code: ['Error code', 'Kod błędu']
  };
  async function exchange() {
    if (!fragment) return;
    contextStatus.textContent = t('loading');
    try {
      const params = new URLSearchParams(fragment.slice(1));
      const code = params.get('ctx') || params.get('code');
      if (!scrubbed || !code || code.length > 2048 || params.getAll('ctx').length + params.getAll('code').length !== 1) throw new Error('Invalid link');
      exchangeController = new AbortController();
      const { response, data } = await post('/api/feedback/context/exchange', { code }, exchangeController, 6000);
      if (!contextAllowed) return;
      if (response.status !== 200 || !data.context || typeof data.context !== 'object' || Array.isArray(data.context) || typeof data.attachment_token !== 'string' || !data.attachment_token) throw new Error('Invalid context');
      for (const [key, label] of Object.entries(labels)) {
        const value = data.context[key];
        if (value === undefined || value === null) continue;
        if (!['string', 'number', 'boolean'].includes(typeof value)) throw new Error('Invalid field');
        const dt = document.createElement('dt'), dd = document.createElement('dd');
        dt.textContent = label[pl ? 1 : 0];
        dd.textContent = String(value);
        $('context-preview').append(dt, dd);
      }
      // Nickname is hidden until exchange completes, so no in-progress input is overwritten.
      if (data.context.nickname != null && typeof data.context.nickname !== 'string') throw new Error('Invalid nickname');
      $('nickname').value = data.context.nickname || '';
      if (data.diagnostics != null) {
        const diagnostic = data.diagnostics;
        if (typeof diagnostic.id !== 'string' || !Array.isArray(diagnostic.events) || !diagnostic.events.every(item => item && typeof item.type === 'string' && Number.isFinite(item.ago_ms) && item.ago_ms >= 0)) throw new Error('Invalid diagnostics');
        $('diagnostics-preview').textContent = JSON.stringify({
          id: diagnostic.id,
          events: diagnostic.events.map(item => ({ type: item.type, ago_ms: item.ago_ms }))
        }, null, 2);
        $('diagnostics').hidden = false;
      }
      attachmentToken = data.attachment_token;
      $('attachment').hidden = false;
      contextStatus.textContent = t('ready');
    } catch (_) {
      if (contextAllowed) {
        detach();
        contextStatus.textContent = t('unavailable');
      }
    }
  }
  exchange();
})();
