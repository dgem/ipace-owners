const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const context = {window:{}};
vm.runInNewContext(fs.readFileSync('src/assets/js/journey-analysis.js', 'utf8'), context);
const {parse, analyse} = context.window.ipaceJourneys;
const options = {unit:'mi', range:200, speed:50, consumption:35, period:'unknown'};
const legacy = '1234567890123,"01/04/2025","22:00","02/04/2025","00:00","Secret, Lane","Private ""building""\nroad"';
const header = 'Start Date,Start Time,End Date,End Time,Distance (miles),Energy Used (kWh),GPS';
const measured = (date,start,end,mi,kwh) => [date,start,date,end,mi,kwh,'Private GPS'].join(',');

test('InControl seven-column CSV keeps only day, elapsed time and numeric measurements in memory', () => {
  const data = parse(['\uFEFF'+legacy+'\r\n',legacy]);
  assert.equal(data.duplicates,1);
  assert.equal(data.trips.length,1);
  assert.equal(data.needsSpeed,true);
  assert.equal(data.trips[0].seconds,7200);
  assert.doesNotMatch(JSON.stringify(data),/Secret|Private|1234567890123/);
  const summary = analyse(data, options);
  assert.equal(summary.groups[0].bands[3].modelWh,35000);
  assert.equal(summary.groups[0].bands[3].energyCount,0);
  assert.doesNotMatch(JSON.stringify(summary), /Secret|Private|GPS|1234567890123|22:00|2025|day"|change/);
  assert.throws(() => analyse(data,{...options,speed:0}),/speed/);
});

test('count a round trip once per driving day and do not compound an existing cap', () => {
  const rows = [header, measured('01/01/2025','01:00','03:00',90,30),measured('01/01/2025','12:00','14:00',100,34),
    measured('02/01/2025','06:00','10:00',180,61), measured('03/01/2025','06:00','10:00',200,68),
    measured('04/01/2025','06:00','10:00',201,69)];
  const summary = analyse(parse([rows.join('\n')]), {...options,period:'split',change:'2025-01-02'});
  const [before,after] = summary.groups;
  assert.equal(summary.speed,0);
  assert.equal(before.period,'before');
  assert.equal(before.extraDays,1);
  assert.equal(before.extraTrips,0);
  assert.equal(before.bands[3].energyWh,64000);
  assert.equal(after.days,3);
  assert.equal(after.extraTrips,1);
  assert.equal(after.longDays,1);
  assert.equal(after.extraDays,1);
  assert.doesNotMatch(JSON.stringify(summary),/2025|Private|GPS|01:00/);
});

test('fixed bands include boundary values and equivalent metric exports', () => {
  const data = parse([[header,...[1,5,20,60,150].map((d,i)=>measured('01/01/2025','0'+i+':00','0'+(i+1)+':00',d,0))].join('\n')]);
  assert.equal(analyse(data,options).groups[0].bands.every(b=>b.count===1),true);
  const metric = parse(['Start;End;Distance (km);Energy (kWh)\n2025-03-04 13:00;2025-03-04 14:00;12,5;2,4']);
  const b = analyse(metric,{...options,unit:'km'}).groups[0].bands[1];
  assert.equal(b.metres,12500);
  assert.equal(b.energyWh,2400);
});

test('reject unusable files and impossible dates, prefer measured data for duplicates', () => {
  for(const bad of ['', 'x,y,z',legacy.replace('01/04','31/02'),legacy+'"',legacy.replace('02/04','01/04')]) {
    assert.throws(()=>parse([bad]));
  }
  const data = parse([legacy,[header,'01/04/2025,22:00,02/04/2025,00:00,50,15,x','bad'].join('\n')]);
  assert.equal(data.skipped,1);
  assert.equal(data.duplicates,1);
  assert.equal(data.needsSpeed,false);
  assert.equal(data.trips[0].energy,15);
  assert.throws(()=>analyse(data,{...options,period:'split',change:''}),/date/);
});

test('time fields can precede dates or hold entire timestamps', () => {
  for (const csv of [
    'Start Time,End Time,Start Date,End Date\n06:00,07:20,01/04/2025,01/04/2025',
    'Start Time,End Time\n2025-04-01 06:00,2025-04-01 07:20',
    'Trip Start Time,Trip End Time,Trip Start Date,Trip End Date\n06:00,07:20,01/04/2025,01/04/2025'
  ]) assert.equal(parse([csv]).trips[0].seconds, 4800);
});

test('estimate blank distances alongside measured legs, but skip invalid values', () => {
  const csv = [header, measured('01/04/2025','06:00','07:30',90,30),
    measured('01/04/2025','13:00','15:00',' ',32),
    measured('01/04/2025','16:00','17:00','bad',10)].join('\n');
  const data = parse([csv]);
  assert.equal(data.skipped,1);
  assert.equal(data.needsSpeed,true);
  const summary = analyse(data,options);
  assert.equal(summary.speed,50);
  assert.equal(summary.groups[0].extraDays,1);
  assert.equal(summary.groups[0].extraTrips,0);
  assert.equal(summary.groups[0].bands[3].energyWh,62000);
});

test('app CSV and saved portal JSON overlap without leaking locations or double counting regeneration', () => {
  const app = '\uFEFFStart date,Start time,End date,End time,Start location,Start coordinates,End location,End coordinates,Duration (HH:MM),Distance(miles),Average speed(mph),Energy Regenerated(kWh),Efficiency(kWh/100miles)\n01/04/2025,22:00,02/04/2025,00:00,Secret,"51.23,-1.45",Private,"51.77,-1.88",02:00,100,50,3.5,38';
  const portal = JSON.stringify([{journeyId:9876543210123,startAddress:'Private',endAddress:'Secret',
    startDateInUserFormat:'01/04/2025',endDateInUserFormat:'02/04/2025',startTimeInUserFormat:'22:00',endTimeInUserFormat:'00:00',
    tripDistance:'100',distanceUnit:'miles',tripDurationFormatted:'02:00',tripAverageSpeed:'50',speedUnit:'mph',
    energyRegenerated:'3.5',energyRegeneratedUnit:'kWh',averageEnergyConsumption:'38',averageEnergyConsumptionUnit:'kWh/100miles',
    tripEfficiency:'0.0',efficiencyUnit:'mpg'}]);
  for (const files of [[app],[portal],[legacy,app,portal],[portal,legacy,app]]) {
    const data = parse(files);
    assert.equal(data.duplicates,files.length-1);
    assert.equal(data.trips.length,1);
    assert.equal(data.needsSpeed,false);
    const summary = analyse(data,{...options,consumption:0});
    assert.doesNotMatch(JSON.stringify([data,summary]), /Secret|Private|51\.23|9876543210123|2025|22:00/);
    const g = summary.groups[0];
    assert.equal(g.fast,1);
    assert.equal(g.bands[3].energyWh,38000);
    assert.equal(g.bands[3].regenWh,3500);
    assert.equal(g.bands[3].modelWh,0);
  }
});

test('metric consumption is per 100 km, zero rate is unavailable and malformed JSON stays private', () => {
  const data = parse(['Start;End;Distance (km);Average speed (km/h);Efficiency (kWh/100km)\n2025-01-01 10:00;2025-01-01 11:00;50;50;20,2\n2025-01-02 10:00;2025-01-02 11:00;26;26;0']);
  assert.equal(data.trips[0].energy,10.1);
  assert.ok(Number.isNaN(data.trips[1].energy));
  const g = analyse(data,{...options,unit:'km'}).groups[0];
  assert.equal(g.middle,1);
  assert.equal(g.slow,1);
  assert.throws(()=>parse(['[{"startAddress":"Private"']),/Could not read the JSON/);
  assert.throws(()=>parse(['{}']),/JSON list/);
});

test('battery scenarios use complete days and compare shortfalls to the original limit once', () => {
  const values = context.window.ipaceJourneys.energyScenarios({trips:[
    {day:1,energy:40},{day:1,energy:28},{day:2,energy:80},{day:3,energy:NaN},{day:3,energy:95}
  ]},100,80,10);
  const [base,capped,lower,restricted] = values;
  assert.equal(base.budget,72);
  assert.equal(base.days,2);
  assert.equal(base.omitted,1);
  assert.equal(base.over,1);
  assert.equal(capped.budget,64);
  assert.equal(capped.extra,1);
  assert.equal(capped.added,12);
  assert.equal(lower.budget,56);
  assert.equal(restricted.budget,49.6);
});
