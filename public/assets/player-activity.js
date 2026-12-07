(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  // Release gate: the checked-in page never starts production requests.
  if (document.querySelector('[data-population-enabled]')?.dataset.populationEnabled !== 'true') return;
  const API = 'https://api.accretionvr.com/v1/public/population';
  const exactKeys = (value, keys) => value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
  let snapshot = null;

  let controller = null;
  let lastAttempt = 0;
  let renderKey = '';

  function validate(data) {
    if (!exactKeys(data, ['schema_version', 'as_of', 'quality', 'regions']) ||
        data.schema_version !== 1 || typeof data.as_of !== 'string' ||
        !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(data.as_of) ||
        !Number.isFinite(Date.parse(data.as_of)) || Date.parse(data.as_of) > Date.now() + 30000 ||
        !['complete', 'partial', 'unavailable'].includes(data.quality) ||
        !Array.isArray(data.regions) || data.regions.length > 100 ||
        !data.regions.every(row => exactKeys(row, ['region', 'pilots']) &&
          typeof row.region === 'string' && /^[a-z][a-z0-9-]{0,15}$/.test(row.region) &&
          Number.isSafeInteger(row.pilots) && row.pilots >= 0) ||
        new Set(data.regions.map(row => row.region)).size !== data.regions.length) {
      throw new Error('Invalid public regional snapshot');
    }
    return data;
  }

  function render() {
    const age = snapshot ? Math.max(0, Date.now() - Date.parse(snapshot.as_of)) : Infinity;
    const unavailable = !snapshot || snapshot.quality === 'unavailable' || age > 300000;
    const delayed = !unavailable && age > 120000;
    const current = !unavailable && !delayed && snapshot.regions.length > 0;
    const status = unavailable || (!current && !delayed)
      ? 'Regional activity unavailable — unknown does not mean zero.'
      : delayed ? 'Data delayed — current regional counts are unknown.'
        : snapshot.quality === 'partial'
          ? 'Partial coverage — observed regional counts only; missing regions are unknown.'
          : 'Current snapshot — observed network-region activity.';
    if ($('status').textContent !== status) $('status').textContent = status;
    $('updated').textContent = snapshot
      ? `Last measurement: ${new Date(snapshot.as_of).toLocaleString()} · ${snapshot.as_of} · ${Math.floor(age / 1000)} seconds old. Refreshes every 60 seconds while visible.`
      : 'No valid snapshot received. Refreshes every 60 seconds while visible.';
    const rows = current ? snapshot.regions : [];
    const key = JSON.stringify(rows);
    if (renderKey === key) return;
    renderKey = key;
    $('regions').replaceChildren();
    if (!rows.length) {
      const empty = document.createElement('li');
      empty.textContent = 'Regional counts unavailable.';
      $('regions').append(empty);
    }
    rows.forEach(row => {
      const item = document.createElement('li');
      item.className = 'region-card';
      const label = document.createElement('h3');
      label.textContent = `Network region ${row.region.toUpperCase()}`;
      const value = document.createElement('p');
      value.className = 'number';
      value.textContent = `${row.pilots.toLocaleString()} ${row.pilots === 1 ? 'pilot' : 'pilots'}`;
      item.append(label, value);
      $('regions').append(item);
    });
  }

  async function refresh() {
    if (document.hidden || controller) return;
    controller = new AbortController();
    const active = controller;
    const timeout = setTimeout(() => active.abort(), 5000);
    lastAttempt = Date.now();
    $('refresh').disabled = true;
    try {
      const response = await fetch(API, { signal: active.signal, credentials: 'omit', cache: 'no-store',
        redirect: 'error', referrerPolicy: 'no-referrer', headers: { Accept: 'application/json' } });
      if (!response.ok) throw new Error('Public API unavailable');
      snapshot = validate(await response.json());

    } catch {
      snapshot = null;

    } finally {
      clearTimeout(timeout);
      controller = null;
      $('refresh').disabled = false;
      render();
    }
  }

  $('refresh').hidden = false;
  $('refresh').addEventListener('click', refresh);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) controller?.abort();
    else { render(); refresh(); }
  });
  setInterval(() => {
    if (document.hidden) return;
    render();
    if (Date.now() - lastAttempt >= 60000) refresh();
  }, 10000);
  render();
  refresh();
})();