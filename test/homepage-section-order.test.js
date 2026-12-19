const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

const homepage = fs.readFileSync(path.join(__dirname, '..', 'src', 'index.njk'), 'utf8');

function launchHomepage() {
  const launchEnd = homepage.indexOf('<div data-site-mode-only="full">');
  return homepage.slice(0, launchEnd);
}

function visibleText(source) {
  return source
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

function assertText(source, pattern) {
  assert.match(visibleText(source), pattern);
}

test('launch homepage leads with recruitment and constructive resolution', function () {
  const launch = launchHomepage();

  assertText(launch, /Why will 90% show as 100%\?/);
  assertText(launch, /90% charge limit permanent/);
  assertText(launch, /InControl app will show 100%/);
  assertText(launch, /independent group of I-PACE owners/);
  assertText(launch, /A fair deal for early owners/);
  assertText(launch, /battery warranty expires/);
  assertText(launch, /legal counsel within the group to help test the process and options/);
  assertText(launch, /does not enrol you in legal action/);
  assertText(launch, /Free to join. Name and email only/);
  assert.equal((launch.match(/href="\/join\/"/g) || []).length, 2);
  assert.doesNotMatch(visibleText(launch), /State of Health|Submit Vehicle Data/);
});

test('both homepage modes explain H572 and give buyers practical checks', function () {
  const launchWhy = fs.readFileSync(path.join(__dirname, '../src/_includes/partials/h572.njk'), 'utf8');
  assert.equal(homepage.split('include "partials/h572.njk"').length, 3);
  assert.ok(launchHomepage().includes('include "partials/h572.njk"'));
  assertText(launchWhy, /Model years 2019–2021/);
  assertText(launchWhy, /Model year 2022 onwards/);
  assertText(launchWhy, /150,000 miles.*90% to 80%.*300,000 miles/);
  assertText(launchWhy, /Buying a used I-PACE.*VIN/);
  assert.match(launchWhy, /gov.uk\/check-vehicle-recall/);
  assert.match(launchWhy, /RCLRPT-26V067-4840.pdf#page=5/);
  assert.match(launchWhy, /href="\/in-the-press\/"/);
  assert.match(launchWhy, /class="text-muted why-now__intro"/);
  assert.match(launchWhy, /class="two-column launch-why-grid"/);
  assert.equal((launchWhy.match(/class="why-item"/g) || []).length, 4);
  assert.match(launchWhy, /class="callout callout--info launch-registration-callout"/);
  assert.doesNotMatch(launchWhy, /State of Health|Submit Vehicle Data/);
});

test('homepage orders Why now, features, and participation actions', function () {
  const whyNow = homepage.indexOf('<!-- Why now? -->');
  const features = homepage.indexOf('<!-- Feature cards -->');
  const participation = homepage.indexOf('<!-- Participation and next steps -->');

  assert.ok(whyNow > homepage.indexOf('<!-- Hero -->'));
  assert.ok(features > whyNow);
  assert.ok(participation > features);
  assert.match(homepage.slice(whyNow, features), /class="text-muted why-now__intro"/);
  assert.match(homepage.slice(whyNow, features), /class="two-column"/);
  assert.match(homepage.slice(participation), /This is not a legal action/);
  assert.match(homepage.slice(participation), /Get started/);
  assert.match(homepage, /H441 \/ H448 \/ H570 \/ H571 \/ H572/);
  assert.ok(
    homepage.indexOf('Get started', participation) <
      homepage.indexOf('This is not a legal action', participation)
  );
});


test('launch homepage promotes the I-PACE Owners Instagram account without displacing joining', function () {
  assert.ok(homepage.includes('href="https://www.instagram.com/ipaceowners/"'));
  assert.match(homepage, /Follow @ipaceowners/);
});
