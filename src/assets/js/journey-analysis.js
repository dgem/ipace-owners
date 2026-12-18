(function () {
  'use strict';

  var mile = 1.609344;
  var limits = [5, 20, 60, 150];
  var maxRows = 100000;

  // Quoted commas, line breaks and doubled quotes occur in location fields.
  // Project each row immediately. Never send a file or a row to the server.
  function readCSV(text, consume) {
    text = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
    var first = text.slice(0,4096).split('\n', 1)[0];
    var separator = first.includes('\t') ? '\t' : (/^[^",;]*;|^"[^"]*";/.test(first) ? ';' : ',');
    var row = [], field = '', quoted = false, closed = false;
    for (var i = 0; i <= text.length; i++) {
      if (field.length > 4096 || row.length > 128) throw new Error('This does not look like an InControl journey CSV.');
      var ch = i === text.length ? '\n' : text[i];
      if (quoted) {
        if (ch !== '"') field += ch;
        else if (text[i + 1] === '"') { field += '"'; i++; }
        else { quoted = false; closed = true; }
      } else if (ch === separator || ch === '\n') {
        row.push(field.trim());
        field = '';
        closed = false;
        if (ch === '\n') {
          if (row.some(Boolean)) consume(row);
          row = [];
        }
      } else if (ch === '"' && !field && !closed) quoted = true;
      else if (closed || ch === '"') throw new Error('Check the CSV quotation marks. Try a fresh export.');
      else field += ch;
    }
    if (quoted) throw new Error('The CSV ends inside a quoted field. Try a fresh export.');
  }

  function instant(date, time) {
    var parts = /^(\d{1,4})[./-](\d{1,2})[./-](\d{1,4})[ T](\d{1,2}):(\d\d)(?::(\d\d))?$/.exec(date + (time ? ' ' + time : ''));
    if (!parts) return NaN;
    var iso = parts[1].length === 4;
    var year = Number(parts[iso ? 1 : 3]), month = Number(parts[2]), day = Number(parts[iso ? 3 : 1]);
    var value = Date.UTC(year, month - 1, day, +parts[4], +parts[5], +(parts[6] || 0));
    var check = new Date(value);
    if (year < 2000 || year > 2100 || check.getUTCDate() !== day || check.getUTCMonth() !== month - 1 ||
        +parts[4] > 23 || +parts[5] > 59 || +parts[6] > 59) return NaN;
    return value;
  }

  function number(field) {
    return /^\d+(?:[.,]\d+)?$/.test(field) ? Number(field.replace(',', '.')) : NaN;
  }

  function columns(row) {
    var headers = row.map(function (s) { return s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim(); });
    function find(pattern) { return headers.findIndex(function (s) { return pattern.test(s); }); }
    var from = find(/^(?:journey |trip )?start time$/);
    var to = find(/^(?:journey |trip )?(?:end|finish) time$/);
    var start = find(/^(?:journey |trip )?start(?: date(?: (?:and )?time)?)?$/);
    var end = find(/^(?:journey |trip )?(?:end|finish)(?: date(?: (?:and )?time)?)?$/);
    return {
      start: start < 0 ? from : start,
      end: end < 0 ? to : end,
      from: from, to: to,
      km: find(/^(?:(?:journey|trip) )?distance (km|kilometres|kilometers)$/),
      mi: find(/^(?:(?:journey|trip) )?distance (mi|miles)$/),
      energy: find(/^(?:total )?energy(?: used| consumed| consumption)? kwh$/)
    };
  }

  function parse(texts) {
    var seen = new Map(), trips = [], skipped = 0, duplicates = 0, count = 0;
    texts.forEach(function (text) {
      var cols, length;
      readCSV(text, function (row) {
        if (++count > maxRows) throw new Error('Choose exports containing up to 100,000 rows in total.');
        if (!cols) {
          length = row.length;
          if (length === 7 && /^\d+$/.test(row[0])) cols = { start: 1, from: 2, end: 3, to: 4 };
          else {
            cols = columns(row);
            if (cols.start < 0 || cols.end < 0) throw new Error('Choose an InControl journey CSV with start and end dates and times.');
            return;
          }
        }
        var start = instant(row[cols.start], cols.from === cols.start ? '' : row[cols.from]);
        var end = instant(row[cols.end], cols.to === cols.end ? '' : row[cols.to]);
        var seconds = (end - start) / 1000;
        var distance = row[cols.km >= 0 ? cols.km : cols.mi];
        var km = number(distance) * (cols.km >= 0 ? 1 : mile);
        var energy = number(row[cols.energy]);
        if (length !== row.length || !(seconds > 0 && seconds <= 86400) ||
            (distance && !(km > 0 && km <= 3000))) { skipped++; return; }
        var key = start + '/' + end;
        if (!(energy <= 500)) energy = NaN;
        if (seen.has(key)) {
          var existing = seen.get(key);
          if (!isFinite(existing.km)) existing.km = km;
          if (!isFinite(existing.energy)) existing.energy = energy;
          duplicates++;
          return;
        }
        var trip = {day: Math.floor(start / 86400000), seconds: seconds, km: km, energy: energy};
        seen.set(key, trip);
        trips.push(trip);
      });
    });
    if (!trips.length) throw new Error('No usable journeys. Check for day/month/year or ISO dates and 24-hour times.');
    return { trips: trips, skipped: skipped, duplicates: duplicates, needsSpeed: trips.some(function (t) { return !isFinite(t.km); }) };
  }

  function group(period) {
    return { period: period, days: 0, extraDays: 0, longDays: 0, extraTrips: 0, longTrips: 0,
      bands: [0,1,2,3,4].map(function () {
        return { count: 0, metres: 0, seconds: 0, energyWh: 0, energyCount: 0, modelWh: 0 };
      }) };
  }

  function analyse(data, options) {
    var factor = options.unit === 'mi' ? mile : 1;
    var fullMetres = options.range * factor * 1000;
    var range = Math.round(fullMetres);
    var limited = Math.round(fullMetres * 0.9);
    var speed = options.speed * factor;
    var change = instant(options.change, '00:00') / 86400000;
    if (options.period === 'split' && !isFinite(change)) throw new Error('Choose the date the limit started.');
    if (!(range >= 10000 && range <= 1000000)) throw new Error('Enter your typical range before the limit.');
    if (data.needsSpeed && !(speed > 0 && speed <= 200)) throw new Error('Enter a realistic overall average speed.');
    var groups = new Map(), days = new Map();
    function classify(g, metres, suffix) {
      if (metres > range) g['long' + suffix]++;
      else if (metres > limited) g['extra' + suffix]++;
    }
    data.trips.forEach(function (trip) {
      var period = options.period === 'split' ? (trip.day < change ? 'before' : 'after') : options.period;
      if (!groups.has(period)) groups.set(period, group(period));
      var g = groups.get(period);
      var exactMetres = 1000 * (isFinite(trip.km) ? trip.km : speed * trip.seconds / 3600);
      var metres = Math.round(exactMetres);
      var index = limits.filter(function (n) { return metres >= Math.round(n * mile * 1000); }).length;
      var band = g.bands[index];
      band.count++;
      band.seconds += trip.seconds;
      band.metres += metres;
      if (isFinite(trip.energy)) { band.energyWh += Math.round(trip.energy * 1000); band.energyCount++; }
      else if (options.consumption) band.modelWh += Math.round(metres * options.consumption / (factor * 100));
      classify(g, metres, 'Trips');
      days.set(trip.day, {group: g, metres: (days.get(trip.day) || {metres: 0}).metres + exactMetres});
    });
    days.forEach(function (day) { day.group.days++; classify(day.group, Math.round(day.metres), 'Days'); });
    return { version: 1, consumptionTenths: Math.round((options.consumption || 0) * 10), unit: options.unit, range: options.range, speed: data.needsSpeed ? options.speed : 0,
      groups: Array.from(groups.values()).sort(function (a,b) { return b.period.localeCompare(a.period); }) };
  }
  window.ipaceJourneys = {parse: parse, analyse: analyse, limits: limits, mile: mile};
}());
