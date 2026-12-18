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
