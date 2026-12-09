(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const API = 'https://api.accretionvr.com/v1/public/community';
  const exact = (v, keys) => v && typeof v === 'object' && !Array.isArray(v) &&
    Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v, k));
  const count = v => Number.isSafeInteger(v) && v >= 0;
  const fraction = v => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1;
  const time = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(v) && Number.isFinite(Date.parse(v));
  const modes = { wave: 'WAVE', tdm: 'Team Deathmatch', cargo: 'Cargo Clash' };
  let snapshot = null, failed = false, controller = null, lastAttempt = 0;

  // Fail closed on identity-bearing additions; this is an aggregate-only boundary.
  function validate(d) {
    const keys = ['schema_version', 'as_of', 'quality', 'identity', 'totals', 'regions', 'source', 'coverage',
      'room_source', 'room_quality', 'public_rooms', 'joinable_rooms', 'open_seats', 'by_mode', 'recorder',
      'measured_at', 'peak_players', 'peak_at', 'tracking_since', 'record_basis', 'best_start_utc', 'best_end_utc', 'recommendation'];
    const invalid = () => { throw new Error('Invalid public community aggregate'); };
    if (Object.hasOwn(d ?? {}, 'launch_record')) {
      keys.push('launch_record');
      const launch = d.launch_record;
      if (launch !== null && (!exact(launch, ['ccu', 'date', 'source', 'scope', 'time_zone']) ||
          !count(launch.ccu) || launch.ccu === 0 || launch.source !== 'launch_dashboard' ||
          launch.scope !== 'all_regions' || launch.time_zone !== null ||
          typeof launch.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(launch.date) ||
          !Number.isFinite(Date.parse(launch.date)) || new Date(launch.date).toISOString().slice(0, 10) !== launch.date)) invalid();
    }
    if (!exact(d, keys) || d.schema_version !== 1 || !time(d.as_of) || Date.parse(d.as_of) > Date.now() + 30000 ||
        !['estimated', 'unavailable'].includes(d.quality) || d.identity !== 'installation' ||
        d.source !== 'anonymous_install_leases' || d.coverage !== 'partial' || d.room_source !== 'host_reported' ||
        !['partial', 'unavailable'].includes(d.room_quality) || !['fresh', 'unavailable'].includes(d.recorder) ||
        d.record_basis !== 'sampled_observed_installations' ||
        !exact(d.totals, ['online', 'in_menu', 'in_rooms']) || !Object.values(d.totals).every(count) ||
        d.totals.online !== d.totals.in_menu + d.totals.in_rooms ||
        !Array.isArray(d.regions) || d.regions.length > 100 ||
        !d.regions.every(r => exact(r, ['region', 'observed_installs']) && typeof r.region === 'string' && /^[a-z][a-z0-9-]{0,15}$/.test(r.region) && count(r.observed_installs)) ||
        new Set(d.regions.map(r => r.region)).size !== d.regions.length ||
        d.regions.reduce((n, r) => n + r.observed_installs, 0) > d.totals.online ||
        !Array.isArray(d.by_mode) || d.by_mode.length > 3 ||
        !d.by_mode.every(r => exact(r, ['mode', 'rooms', 'joinable_rooms', 'open_seats', 'players']) &&
          Object.hasOwn(modes, r.mode) && [r.rooms, r.joinable_rooms, r.open_seats, r.players].every(count) &&
          r.rooms > 0 && r.joinable_rooms <= r.rooms && (r.joinable_rooms > 0 ? r.open_seats >= r.joinable_rooms : r.open_seats === 0)) ||
        new Set(d.by_mode.map(r => r.mode)).size !== d.by_mode.length) invalid();
    if (d.room_quality === 'unavailable') {
      if ([d.public_rooms, d.joinable_rooms, d.open_seats].some(v => v !== null) || d.by_mode.length) invalid();
    } else if (![d.public_rooms, d.joinable_rooms, d.open_seats].every(count) || d.public_rooms === 0 ||
        !['rooms', 'joinable_rooms', 'open_seats'].every((k, i) => d.by_mode.reduce((n, r) => n + r[k], 0) === [d.public_rooms, d.joinable_rooms, d.open_seats][i])) invalid();
    if (d.measured_at !== null && (!time(d.measured_at) || Date.parse(d.measured_at) > Date.parse(d.as_of))) invalid();
    if (d.recorder === 'fresh' && (d.measured_at === null || Date.parse(d.as_of) - Date.parse(d.measured_at) > 120000)) invalid();
    if (d.peak_players === null) {
      if (d.peak_at !== null || d.tracking_since !== null) invalid();
    } else if (!count(d.peak_players) || !time(d.peak_at) || !time(d.tracking_since) || d.measured_at === null ||
        Date.parse(d.tracking_since) > Date.parse(d.peak_at) || Date.parse(d.peak_at) > Date.parse(d.measured_at)) invalid();
    const r = d.recommendation;
    const recKeys = ['status', 'basis', 'healthy_days', 'lookback_days', 'minimum_healthy_days', 'window_minutes', 'hour_utc', 'availability_lower_bound'];
    const ready = r?.status === 'ready';
    if (!exact(r, ready ? [...recKeys, 'observed_window_days', 'positive_window_days', 'observed_available_fraction', 'mean_observed_installs'] : recKeys) ||
        !['ready', 'insufficient_data'].includes(r.status) || r.basis !== 'observed_installation_availability' ||
        !count(r.healthy_days) || r.healthy_days > 28 || r.lookback_days !== 28 || r.minimum_healthy_days !== 14 || r.window_minutes !== 120) invalid();
    if (ready) {
      if (d.recorder !== 'fresh' || r.healthy_days < 14 || !count(r.hour_utc) || r.hour_utc > 23 ||
          !fraction(r.availability_lower_bound) || !fraction(r.observed_available_fraction) ||
          !count(r.observed_window_days) || r.observed_window_days < 14 || r.observed_window_days > r.healthy_days ||
          !count(r.positive_window_days) || r.positive_window_days < 4 || r.positive_window_days > r.observed_window_days ||
          typeof r.mean_observed_installs !== 'number' || !Number.isFinite(r.mean_observed_installs) || r.mean_observed_installs < 0 ||
          !time(d.best_start_utc) || !time(d.best_end_utc) || Date.parse(d.best_end_utc) - Date.parse(d.best_start_utc) !== 7200000 ||
          Date.parse(d.best_start_utc) <= Date.parse(d.as_of) || Date.parse(d.best_start_utc) - Date.parse(d.as_of) > 86400000 ||
          new Date(d.best_start_utc).getUTCHours() !== r.hour_utc || Date.parse(d.best_start_utc) % 3600000 !== 0) invalid();
    } else if (r.hour_utc !== null || r.availability_lower_bound !== null || d.best_start_utc !== null || d.best_end_utc !== null) invalid();
    return d;
  }

  function localDate(value) {
    return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value));
  }
  function render() {
    const age = snapshot ? Math.max(0, Date.now() - Date.parse(snapshot.as_of)) : Infinity;
    const stale = failed || age > 120000;
    const current = snapshot && !stale;
    const presence = snapshot && age <= 300000 && snapshot.quality === 'estimated';
    const rooms = snapshot && age <= 300000 && snapshot.room_quality === 'partial';
    $('status').textContent = !snapshot ? 'Activity unavailable — unknown does not mean zero.'
      : age > 300000 ? 'Activity unavailable — last snapshot expired. Unknown does not mean zero.'
        : stale ? 'Data delayed — values below are last known, not current.'
          : 'Live estimates · partial coverage · reporting installations and hosts only.';
    $('status').dataset.state = !snapshot || age > 300000 ? 'unavailable' : stale ? 'stale' : 'live';
    $('updated').textContent = snapshot
      ? `Last response: ${localDate(snapshot.as_of)} · ${Math.floor(age / 1000)} seconds old. Refreshes every 60 seconds while visible.`
      : 'Waiting for a valid public response. Refreshes every 60 seconds while visible.';
    for (const [id, key] of [['online', 'online'], ['menu', 'in_menu'], ['in-rooms', 'in_rooms']]) {
      $(id).textContent = presence ? snapshot.totals[key].toLocaleString() : '—';
    }
    $('presence-note').textContent = presence ? `${stale ? 'Last known' : 'Observed'} installations: online = in menu + in rooms. Not verified unique people.`
      : 'No fresh reporting installations available. This is not a confirmed global zero.';
    for (const [id, key] of [['rooms', 'public_rooms'], ['joinable', 'joinable_rooms'], ['seats', 'open_seats']]) {
      $(id).textContent = rooms ? snapshot[key].toLocaleString() : '—';
    }
    $('room-note').textContent = rooms ? `${stale ? 'Last known' : 'Host-reported'} public rooms, including full and closed rooms. Open rooms have spare seats; version compatibility and ping are not checked here.`
      : 'No fresh host reports available. The public room catalog is unknown, not empty.';
    $('modes').replaceChildren();
    if (rooms) for (const row of snapshot.by_mode) {
      const item = document.createElement('li');
      const title = document.createElement('h3');
      title.textContent = modes[row.mode];
      const detail = document.createElement('p');
      detail.textContent = `${row.rooms} ${row.rooms === 1 ? 'room' : 'rooms'} · ${row.joinable_rooms} open · ${row.open_seats} spare seats · ${row.players} host-reported occupants`;
      item.append(title, detail);
      $('modes').append(item);
    } else {
      const item = document.createElement('li');
      item.textContent = 'Mode activity unavailable.';
      $('modes').append(item);
    }
    const launch = snapshot?.launch_record;
    $('launch-ccu').textContent = launch ? launch.ccu.toLocaleString() : '—';
    // Date-only evidence has no known timezone; UTC formatting preserves the calendar date.
    $('launch-date').textContent = launch
      ? `All regions · ${new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(launch.date))}`
      : 'Launch record unavailable.';
    $('peak').textContent = snapshot?.peak_players != null ? snapshot.peak_players.toLocaleString() : '—';
    $('peak-at').textContent = snapshot?.peak_at ? `Sampled on ${localDate(snapshot.peak_at)}` : snapshot ? 'No sampled record yet.' : 'Sampled record unavailable.';
    $('tracking').textContent = snapshot?.tracking_since ? `Tracking since ${localDate(snapshot.tracking_since)}` : snapshot ? 'Tracking has not recorded its first sample yet.' : 'Tracking start unavailable.';
    $('recorder').textContent = snapshot?.measured_at
      ? `Last minute sample: ${localDate(snapshot.measured_at)} · ${current && snapshot.recorder === 'fresh' && Date.now() - Date.parse(snapshot.measured_at) <= 120000 ? 'recorder fresh' : 'recorder unavailable or delayed'}.`
      : 'Minute recorder unavailable.';
    const rec = snapshot?.recommendation;
    const ready = current && snapshot.recorder === 'fresh' && Date.now() - Date.parse(snapshot.measured_at) <= 120000 &&
      rec.status === 'ready' && Date.parse(snapshot.best_start_utc) > Date.now();
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    $('best').textContent = ready ? `${localDate(snapshot.best_start_utc)} – ${localDate(snapshot.best_end_utc)} (${zone})`
      : 'Learning — no reliable play window yet.';
    $('learning').textContent = ready
      ? `Historical availability suggestion from ${rec.healthy_days} healthy days in the last 28 completed UTC days. Shown in your local timezone (${zone}); the ranking uses UTC hours. Not a forecast or guaranteed match.`
      : `${rec && current ? rec.healthy_days : 'Unknown'} healthy days in the last 28 completed UTC days. At least 14 well-covered days and recurring availability are needed; missing or flat signals and stale data can keep learning active. No fallback time is invented.`;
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
      failed = false;
    } catch { failed = true; } // Keep last-known aggregates, but never label them current.
    finally {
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
  window.addEventListener('online', refresh);
  setInterval(() => {
    if (document.hidden) return;
    render();
    if (Date.now() - lastAttempt >= 60000) refresh();
  }, 10000);
  render();
  refresh();
})();
