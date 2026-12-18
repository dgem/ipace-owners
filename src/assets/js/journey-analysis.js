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
    var raw = typeof field === 'number' || typeof field === 'string' ? String(field).trim() : '';
    return /^\d+(?:[.,]\d+)?$/.test(raw) ? Number(raw.replace(',', '.')) : NaN;
  }

  function columns(row) {
    var headers = row.map(function (s) { return s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim(); });
    function find(pattern) { return headers.findIndex(function (s) { return pattern.test(s); }); }
    var from = find(/^(?:journey |trip )?start time$/);
    var to = find(/^(?:journey |trip )?(?:end|finish) time$/);
    var start = find(/^(?:journey |trip )?start(?: date(?: (?:and )?time)?)?$/);
    var end = find(/^(?:journey |trip )?(?:end|finish)(?: date(?: (?:and )?time)?)?$/);
    return {
      start: start < 0 ? from : start, end: end < 0 ? to : end, from: from, to: to,
      km: find(/^(?:(?:journey|trip) )?distance (km|kilometres|kilometers)$/),
      mi: find(/^(?:(?:journey|trip) )?distance (mi|miles)$/),
      energy: find(/^(?:total )?energy(?: used| consumed| consumption)? kwh$/),
      regen: find(/^energy regenerated kwh$/),
      mph: find(/^average speed mph$/), kph: find(/^average speed (km h|kmh|kph)$/),
      rateMi: find(/^(efficiency|average energy consumption) kwh 100 ?(mi|miles)$/),
      rateKm: find(/^(efficiency|average energy consumption) kwh 100 ?km$/),
      duration: find(/^duration hh mm$/)
    };
  }

  function portalRows(text, accept) {
    var records;
    try { records = JSON.parse(text); }
    catch { throw new Error('Could not read the JSON. Choose the original InControl journey export.'); }
    if (!Array.isArray(records)) throw new Error('Choose a JSON list of InControl journeys.');
    records.forEach(function (item) {
      if (!item || typeof item !== 'object') { accept({}); return; }
      var unit = String(item.distanceUnit).toLowerCase();
      var rateUnit = String(item.averageEnergyConsumptionUnit).toLowerCase().replace(/\s/g, '');
      var speedUnit = String(item.speedUnit).toLowerCase();
      accept({
        start: instant(item.startDateInUserFormat, item.startTimeInUserFormat),
        end: instant(item.endDateInUserFormat, item.endTimeInUserFormat),
        duration: item.tripDurationFormatted,
        distance: item.tripDistance,
        factor: /^(mi|miles)$/.test(unit) ? mile : /^(km|kilometres|kilometers)$/.test(unit) ? 1 : NaN,
        rate: number(item.averageEnergyConsumption),
        rateFactor: /^kwh\/100(mi|miles)$/.test(rateUnit) ? mile : rateUnit === 'kwh/100km' ? 1 : NaN,
        regen: String(item.energyRegeneratedUnit).toLowerCase() === 'kwh' ? number(item.energyRegenerated) : NaN,
        speed: number(item.tripAverageSpeed) * (speedUnit === 'mph' ? mile : /^(km\/h|kmh|kph)$/.test(speedUnit) ? 1 : NaN)
      });
    });
  }

  function csvRows(text, accept) {
    var cols, length;
    readCSV(text, function (row) {
      if (!cols) {
        length = row.length;
        if (length === 7 && /^\d+$/.test(row[0])) cols = { start: 1, from: 2, end: 3, to: 4 };
        else {
          cols = columns(row);
          if (cols.start < 0 || cols.end < 0) throw new Error('Choose an InControl journey CSV with start and end dates and times.');
          return;
        }
      }
      if (length !== row.length) { accept({}); return; }
      accept({
        start: instant(row[cols.start], cols.from === cols.start ? '' : row[cols.from]),
        end: instant(row[cols.end], cols.to === cols.end ? '' : row[cols.to]),
        duration: row[cols.duration],
        distance: row[cols.km >= 0 ? cols.km : cols.mi],
        factor: cols.km >= 0 ? 1 : mile,
        rate: number(row[cols.rateKm >= 0 ? cols.rateKm : cols.rateMi]),
        rateFactor: cols.rateKm >= 0 ? 1 : mile,
        energy: number(row[cols.energy]),
        regen: number(row[cols.regen]),
        speed: cols.kph >= 0 ? number(row[cols.kph]) : number(row[cols.mph]) * mile
      });
    });
  }

  function parse(texts) {
    var seen = new Map(), trips = [], skipped = 0, duplicates = 0, count = 0;
    function accept(record) {
      if (++count > maxRows) throw new Error('Choose exports containing up to 100,000 journeys in total.');
      var seconds = (record.end - record.start) / 1000;
      var elapsed = /^(\d{1,2}):([0-5]\d)$/.exec(record.duration);
      if (elapsed && (+elapsed[1] || +elapsed[2])) seconds = +elapsed[1] * 3600 + +elapsed[2] * 60;
      var km = number(record.distance) * record.factor;
      if (!Number.isFinite(record.start) || !Number.isFinite(record.end) || record.end < record.start ||
          !(seconds > 0 && seconds <= 86400) ||
          (record.distance != null && record.distance !== '' && !(km > 0 && km <= 3000))) { skipped++; return; }
      var key = record.start + '/' + record.end;
      var trip = seen.get(key);
      if (!trip) {
        trip = {day: Math.floor(record.start / 86400000), seconds: seconds, km: NaN, energy: NaN, regen: NaN, speed: NaN, rate: NaN};
        seen.set(key, trip);
        trips.push(trip);
      } else duplicates++;
      if (!isFinite(trip.km)) trip.km = km;
      if (!isFinite(trip.speed) && record.speed <= 350) trip.speed = record.speed;
      if (!isFinite(trip.energy) && record.energy <= 500) trip.energy = record.energy;
      if (!isFinite(trip.regen) && record.regen <= 500) trip.regen = record.regen;
      if (!isFinite(trip.rate) && record.rate > 0) trip.rate = record.rate / record.rateFactor;
    }
    texts.forEach(function (text) {
      var content = text.trimStart();
      if (content.startsWith('[') || content.startsWith('{')) portalRows(content, accept);
      else csvRows(content, accept);
    });
    if (!trips.length) throw new Error('No usable journeys. Choose an InControl export with day-first or ISO dates and 24-hour times.');
    trips.forEach(function (trip) {
      // kWh per 100 distance units is a rate. Regeneration is a separate
      // reading and must not be deducted again.
      var calculated = trip.km * trip.rate / 100;
      if (!isFinite(trip.energy) && calculated <= 500) trip.energy = calculated;
    });
    return { trips: trips, skipped: skipped, duplicates: duplicates, needsSpeed: trips.some(function (t) { return !isFinite(t.km); }) };
  }

  function group(period) {
    return { period: period, slow: 0, middle: 0, fast: 0, days: 0, extraDays: 0, longDays: 0, extraTrips: 0, longTrips: 0,
      bands: [0,1,2,3,4].map(function () {
        return { count: 0, metres: 0, seconds: 0, regenWh: 0, regenCount: 0, energyWh: 0, energyCount: 0, modelWh: 0 };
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
      if (isFinite(trip.speed)) {
        if (trip.speed < 20 * mile) g.slow++;
        else if (trip.speed < 45 * mile) g.middle++;
        else g.fast++;
      }
      if (isFinite(trip.regen)) { band.regenWh += Math.round(trip.regen * 1000); band.regenCount++; }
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
  // Optional local exploration only. Omit the whole start-day if any energy
  // reading is unavailable. Only actual readings and exported rates qualify.
  function energyScenarios(data, capacity, health, reserve) {
    var days = new Map();
    data.trips.forEach(function (t) {
      var previous = days.has(t.day) ? days.get(t.day) : 0;
      days.set(t.day, previous + t.energy);
    });
    var complete = Array.from(days.values()).filter(Number.isFinite);
    var usable = capacity * health / 100;
    var baseline = Math.round(usable * (100 - reserve) * 10);
    return [100,90,80,72].map(function (limit) {
      var budget = Math.round(usable * (limit - reserve) * 10);
      var over = 0, extra = 0, addedWh = 0;
      complete.forEach(function (kwh) {
        var demand = Math.round(kwh * 1000);
        if (demand > budget) {
          over++;
          if (demand <= baseline) extra++;
          addedWh += Math.min(demand, baseline) - budget;
        }
      });
      return {limit:limit, days:complete.length, omitted:days.size - complete.length,
        budget:budget / 1000, over:over, extra:extra, added:addedWh / 1000};
    });
  }
  window.ipaceJourneys = {energyScenarios: energyScenarios, parse: parse, analyse: analyse, limits: limits, mile: mile};
}());
