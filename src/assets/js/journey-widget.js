(function () {
  'use strict';

  var engine = window.ipaceJourneys;
  var periods = {before: 'Before the limit', after: 'Already limited', unknown: 'Limit status unknown'};
  function fmt(value) {
    return Number(value).toLocaleString('en-GB', {maximumFractionDigits: 1});
  }
  function count(n, word) { return fmt(n) + ' ' + word + (n === 1 ? '' : 's'); }
  function duration(seconds) {
    var minutes = Math.round(seconds / 60);
    return Math.floor(minutes / 60) + 'h ' + minutes % 60 + 'm';
  }
  function speedUnit(unit) { return unit === 'mi' ? 'mph' : 'km/h'; }
  function sum(g, key) {
    return g.bands.reduce(function (n, b) { return n + b[key]; }, 0);
  }
  function energy(b) {
    var parts = [];
    if (b.energyCount) parts.push(fmt(b.energyWh / 1000) + ' kWh' + (b.energyCount === b.count ? '' : ' over ' + fmt(b.energyCount) + ' trips'));
    if (b.modelWh) parts.push(fmt(b.modelWh / 1000) + ' kWh estimated');
    return parts.join(' + ') || 'No energy data';
  }
  function groupReport(g, unit) {
    var trips = sum(g, 'count');
    var divisor = unit === 'mi' ? engine.mile : 1;
    var edges = [0].concat(engine.limits.map(function (n) { return fmt(n * engine.mile / divisor); }));
    var totalMetres = sum(g, 'metres');
    var totalSeconds = sum(g, 'seconds');
    var energyTotal = energy({count:trips, energyCount:sum(g, 'energyCount'), energyWh:sum(g, 'energyWh'), modelWh:sum(g, 'modelWh')});
    var speeds = g.slow + g.middle + g.fast;
    var slow = fmt(20 * engine.mile / divisor), fast = fmt(45 * engine.mile / divisor);
    var speedContext = speeds ? '<h5>Recorded average trip speeds</h5><p>' + fmt(g.slow) + ' below ' + slow + ' · ' +
      fmt(g.middle) + ' from ' + slow + ' to under ' + fast + ' · ' + fmt(g.fast) + ' at least ' + fast + ' ' + speedUnit(unit) + '</p>' : '';
    var regenCount = sum(g, 'regenCount');
    var regen = regenCount ? '<p>' + fmt(sum(g, 'regenWh') / 1000) + ' kWh regenerated across ' + fmt(regenCount) + ' trips. Shown separately.</p>' : '';
    var bands = g.bands.map(function (b, i) {
      var label = edges[i] + (i === 4 ? '+' : '–' + edges[i+1]) + ' ' + unit;
      var distance = b.metres / 1000 / divisor;
      return '<li><div class="journey-distribution"><strong>' + label + '</strong><meter aria-label="' + label + '" min="0" max="' + trips + '" value="' + b.count + '"></meter><b>' +
        fmt(b.count) + '</b></div>' + (b.count ? '<p>' + fmt(distance) + ' ' + unit + ' · ' + duration(b.seconds) + ' · ' +
          fmt(distance * 3600 / b.seconds) + ' ' + speedUnit(unit) + ' avg · ' + energy(b) + (b.regenCount ? ' · ' + fmt(b.regenWh / 1000) + ' kWh recovered' : '') + '</p>' : '') + '</li>';
    }).join('');
    return '<section class="journey-group"><h4>' + periods[g.period] + '</h4>' +
      '<div class="journey-numbers"><div><strong>' + fmt(g.extraDays) + ' of ' + fmt(g.days) + '</strong>driving days newly over range</div>' +
      '<div><strong>' + fmt(g.extraTrips) + ' of ' + fmt(trips) + '</strong>individual trips newly over range</div></div>' +
      '<p>' + count(g.longDays, 'day') + ' and ' + count(g.longTrips, 'trip') + ' exceeded even the original range.</p>' +
      (g.period === 'after' ? '<p>These trips already reflect the limit. No further 10% reduction is applied.</p>' : '') +
      '<h5>Trips by distance</h5><p>' + fmt(totalMetres / 1000 / divisor) + ' ' + unit + ' in ' + duration(totalSeconds) +
      ' · ' + fmt(totalMetres * 3.6 / totalSeconds / divisor) + ' ' + speedUnit(unit) + ' avg · ' + energyTotal + '</p>' + regen +
      '<ul class="journey-bands">' + bands + '</ul>' + speedContext + '</section>';
  }
  function report(summary) {
    var unit = summary.unit === 'mi' ? 'mi' : 'km';
    var range = summary.range;
    var days = summary.groups.reduce(function (n,g) { return n + g.days; }, 0);
    var affected = summary.groups.reduce(function (n,g) { return n + g.extraDays; }, 0);
    return '<div class="journey-range"><h3>Extra charging could be needed on ' + fmt(affected) + ' of ' + count(days, 'driving day') + '</h3>' +
      '<p>' + fmt(range / 10) + ' ' + unit + ' less range per full charge</p>' +
      '<p>Original range <strong>' + fmt(range) + ' ' + unit + '</strong></p><div class="journey-track"></div>' +
      '<p>At 90% <strong>' + fmt(range * 0.9) + ' ' + unit + '</strong></p><div class="journey-track journey-track--limited"></div></div>' +
      '<p class="journey-note">' + (summary.consumptionTenths ? 'Energy estimates use ' + fmt(summary.consumptionTenths / 10) + ' kWh per 100 ' + unit + '. ' : '') + (summary.speed ? 'Estimate using ' + fmt(summary.speed) + ' ' + speedUnit(unit) + ' for trips without distance. Short and long trips may have very different speeds.' : 'Distances from your export.') +
      ' We add up trips starting on the same calendar day. A day between the two ranges might need a top-up. We assume a full start and no charging during the day. These are scenarios, not recorded stops. Energy totals use exported kWh or distance × reported consumption. Regeneration is not deducted again.</p>' +
      summary.groups.map(function (g) { return groupReport(g, unit); }).join('');
  }

  async function request(path, method, body) {
    var token = await window.ipaceGetIdentityToken();
    if (!token) throw new Error('Sign in again to continue.');
    var headers = { Authorization: 'Bearer ' + token };
    if (body) headers['Content-Type'] = 'application/json';
    var response = await fetch(path, {method: method, headers: headers, cache: 'no-store', body: body && JSON.stringify(body)});
    if (!response.ok) throw new Error('Check your connection and sign-in, then try again.');
    return response.json();
  }

  window.ipaceJourneyWidget = function (root, id) {
    root.append(document.getElementById('journey-template').content.cloneNode(true));
    function get(selector) { return root.querySelector(selector); }
    var form = get('.journey-form'), fields = {}, files = get('#journey-files'), status = get('[data-status]');
    form.querySelectorAll('[data-setting]').forEach(function (field) { fields[field.dataset.setting] = field; });
    var saved = get('[data-saved]'), preview = get('[data-preview]'), result = get('[data-result]');
    var endpoint = '/api/member/journeys', path = endpoint + '?vehicleId=' + encodeURIComponent(id);
    var data, summary, generation = 0, loaded = false, busy = false;
    var explorer = get('[data-scenarios]');
    function compareLimits() {
      var capacity = get('#j-capacity'), health = get('#j-health'), reserve = get('#j-reserve');
      var home = get('#j-home'), away = get('#j-away'), output = get('[data-energy-report]');
      health.previousElementSibling.querySelector('output').textContent = health.value + '%';
      reserve.previousElementSibling.querySelector('output').textContent = reserve.value + '%';
      if (!data || !capacity.value || !capacity.validity.valid) {
        output.textContent = 'Enter the usable battery capacity in kWh to compare four limits.';
        return;
      }
      var priced = home.value && away.value && home.validity.valid && away.validity.valid;
      var scenarios = engine.energyScenarios(data, +capacity.value, +health.value, +reserve.value);
      output.innerHTML = '<p>' + count(scenarios[0].days, 'day') + ' with complete energy data. ' + count(scenarios[0].omitted, 'day') +
        ' excluded.</p><div class="journey-numbers">' + scenarios.map(function (s) {
        var cost = s.added * (+away.value - +home.value);
        return '<div><strong>' + s.limit + '% · ' + fmt(s.budget) + ' kWh</strong>' + count(s.over, 'day') + ' needing a top-up' +
          (s.limit === 100 ? '<p>Original battery limit</p>' : '<p>' + fmt(s.extra) + ' newly affected · ' + fmt(s.added) +
            ' extra kWh away from home</p>' + (priced ? '<p>Cost difference vs 100% in your currency <b>' + cost.toFixed(2) + '</b></p>' : '')) + '</div>';
      }).join('') + '</div>';
    }
    explorer.addEventListener('input', compareLimits);
    function invalidate() {
      summary = null;
      preview.hidden = true;
      result.textContent = '';
      status.textContent = '';
    }
    function reset() {
      generation++;
      data = null;
      files.value = '';
      root.querySelectorAll('input:not([type=file]), select').forEach(function (field) {
        if (field.tagName === 'SELECT') field.selectedIndex = 0;
        else field.value = field.defaultValue;
      });
      explorer.open = false;
      get('[data-energy-report]').textContent = '';
      invalidate();
      get('[data-read]').textContent = '';
      get('[data-settings]').hidden = true;
      settings();
    }
    function settings() {
      var mi = fields.unit.value === 'mi';
      get('[data-units]').textContent = fields.unit.value;
      get('[data-speed-unit]').textContent = speedUnit(fields.unit.value);
      get('[data-energy-unit]').textContent = fields.unit.value;
      fields.consumption.max = mi ? 160 : 100;
      fields.consumption.disabled = get('[data-consumption]').hidden = !(data && data.trips.some(function (t) { return !isFinite(t.energy); }));
      fields.range.max = mi ? 621 : 1000;
      fields.speed.max = mi ? 124 : 200;
      fields.speed.disabled = get('[data-speed]').hidden = !(data && data.needsSpeed);
      fields.speed.required = !fields.speed.disabled;
      fields.change.disabled = get('[data-change]').hidden = fields.period.value !== 'split';
      fields.change.required = !fields.change.disabled;
    }
    function showSaved(value) {
      saved.innerHTML = value ? '<details><summary>Saved summary · ' + fmt(value.range * 0.9) + ' ' + (value.unit === 'mi' ? 'mi' : 'km') +
        ' at 90%</summary>' + report(value) + '<button type="button" class="btn btn--secondary" data-remove>Remove my summary</button></details>' : '';
    }
    get('details').addEventListener('toggle', async function () {
      if (loaded || busy || !this.open) return;
      busy = true;
      try {
        var response = await request(path, 'GET');
        showSaved(response.summary);
        loaded = true;
      } catch {
        status.textContent = 'Saved results unavailable. You can still preview your files.';
      } finally { busy = false; }
    });
    files.addEventListener('change', async function () {
      var current = ++generation;
      var list = Array.from(files.files);
      data = null;
      invalidate();
      get('[data-settings]').hidden = true;
      var message = get('[data-read]');
      message.textContent = '';
      if (!list.length) return;
      if (list.reduce(function (n, file) { return n + file.size; }, 0) > 20000000 || list.length > 30) {
        message.textContent = 'Choose up to 30 files totalling 20 MB or less.';
        return;
      }
      message.textContent = 'Reading on this device…';
      try {
        var texts = await Promise.all(list.map(function (file) { return file.text(); }));
        if (current !== generation) return;
        data = engine.parse(texts);
        var drivingDays = new Set(data.trips.map(function (trip) { return trip.day; })).size;
        var time = data.trips.reduce(function (seconds, trip) { return seconds + trip.seconds; }, 0);
        message.textContent = count(data.trips.length, 'journey') + ' across ' + count(drivingDays, 'driving day') + ' · ' + duration(time) + ' recorded. ' + (data.skipped ? fmt(data.skipped) + ' invalid rows skipped. ' : '') +
          (data.duplicates ? count(data.duplicates, 'duplicate journey') + ' ignored. ' : '') +
          (data.needsSpeed ? 'Enter your average speed to estimate missing distances. ' : '') +
          (data.trips.some(function (trip) { return isFinite(trip.energy); }) ? '' : 'No usable energy readings in this export.');
        settings();
        get('[data-settings]').hidden = false;
      } catch (error) {
        if (current === generation) message.textContent = error instanceof DOMException ? 'Could not read the file. Try again.' : error.message;
      }
    });
    form.addEventListener('input', invalidate);
    form.addEventListener('change', function (event) {
      if (event.target !== files) invalidate();
      if (event.target === fields.unit) {
        var multiple = fields.unit.value === 'mi' ? 1 / engine.mile : engine.mile;
        if (fields.consumption.value) fields.consumption.value = Math.round(fields.consumption.value * 10 / multiple) / 10;
        [fields.range, fields.speed].forEach(function (field) { if (field.value) field.value = Math.round(field.value * multiple); });
      }
      settings();
    });
    form.addEventListener('keydown', function (event) {
      if (event.key === 'Enter' && event.target.type === 'number') get('[data-calculate]').click();
    });
    get('[data-calculate]').addEventListener('click', function () {
      if (!data || !Object.values(fields).every(function (input) { return input.reportValidity(); })) return;
      try {
        summary = engine.analyse(data, {consumption: fields.consumption.disabled ? 0 : +fields.consumption.value, range: +fields.range.value, speed: +fields.speed.value, unit: fields.unit.value,
          period: fields.period.value, change: fields.change.value});
        result.innerHTML = report(summary);
        explorer.hidden = !data.trips.some(function (t) { return isFinite(t.energy); });
        if (!explorer.hidden) compareLimits();
        preview.hidden = false;
        result.focus({preventScroll:true});
        result.scrollIntoView({block:'start'});
      } catch (error) { status.textContent = error.message; }
    });
    get('[data-clear]').addEventListener('click', function () { reset(); files.focus(); });
    root.addEventListener('click', async function (event) {
      var remove = event.target.closest('[data-remove]');
      if (!remove && !event.target.closest('[data-save]')) return;
      if (busy) { status.textContent = 'Please wait for the current request to finish.'; return; }
      if (remove && !window.confirm('Remove this car’s saved summary from your dashboard and group totals?')) return;
      if (!remove && !summary) return;
      busy = true;
      var active = summary;
      status.textContent = remove ? 'Removing…' : 'Saving…';
      try {
        var response = remove ? await request(path, 'DELETE') : await request(endpoint, 'POST', {vehicleId:id, summary:active});
        showSaved(response.summary);
        loaded = true;
        if (!remove && active === summary) reset();
        status.textContent = remove ? 'Summary removed.' : 'Summary saved. Thank you for contributing.';
        if (!remove && saved.firstChild) saved.firstChild.open = true;
      } catch { status.textContent = 'Could not update your summary. Check your sign-in and try again.'; }
      finally { busy = false; }
    });
  };

  var totals = document.querySelector('[data-journey-totals]');
  if (totals) totals.addEventListener('click', async function () {
    var output = document.querySelector('[data-journey-report]');
    output.textContent = 'Loading…';
    try {
      var response = await request('/api/admin/journeys', 'GET');
      output.innerHTML = ['measured', 'estimated'].map(function (key) {
        var source = response[key];
        if (!source) return '';
        return '<h3>' + (key === 'measured' ? 'Recorded distances' : 'Includes estimated distances') + ' · ' + fmt(source.vehicles) +
          (source.vehicles === 1 ? ' vehicle</h3>' : ' vehicles</h3>') + source.groups.map(function (g) { return groupReport(g, 'mi'); }).join('');
      }).join('') || 'No summaries contributed yet.';
    } catch { output.textContent = 'Group totals unavailable. Check your admin sign-in and try again.'; }
  });
}());
