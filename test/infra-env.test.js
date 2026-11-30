const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { resolve, join } = require('node:path');
const { test } = require('node:test');
const { readFileSync, mkdtempSync, mkdirSync, copyFileSync, writeFileSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');

const repoRoot = resolve(__dirname, '..');
const scriptPath = resolve(repoRoot, 'scripts/infra-env.sh');

function runConfig(environment, tfvars) {
  return spawnSync(scriptPath, ['config'], {
    cwd: repoRoot,
    encoding: 'utf8',
    env: {
      ...process.env,
      ENV: environment,
      TFVARS: tfvars,
    },
  });
}

test('resolves staging infrastructure configuration without cloud access', function () {
  const result = runConfig('staging', 'staging.tfvars.example');

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Environment: staging/);
  assert.match(result.stdout, /Project: ipace-owners-staging/);
  assert.match(result.stdout, /Quota project: ipace-owners-staging/);
  assert.match(result.stdout, /Workspace: staging/);
  assert.match(result.stdout, /staging\.tfvars\.example/);
});

test('resolves production infrastructure configuration without cloud access', function () {
  const result = runConfig('production', 'production.tfvars.example');

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Environment: production/);
  assert.match(result.stdout, /Project: ipace-owners-production/);
  assert.match(result.stdout, /Workspace: production/);
});

test('requires an explicit infrastructure environment', function () {
  const result = runConfig('', 'staging.tfvars.example');

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /ENV must be staging or production/);
});

test('rejects tfvars for a different environment', function () {
  const result = runConfig('production', 'staging.tfvars.example');

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /does not match environment/);
});

test('local infra commands source only ignored environment-scoped application and commerce credentials', function () {
  const script = readFileSync(scriptPath, 'utf8');
  const example = readFileSync(resolve(repoRoot, '.env.example'), 'utf8');
  const ignore = readFileSync(resolve(repoRoot, '.gitignore'), 'utf8');

  assert.match(ignore, /^\.env$/m);
  assert.match(script, /source "\$\{repo_root\}\/\.env"/);
  assert.match(script, /scoped_name=.*secret_name.*secret_suffix/);
  assert.match(script, /Never fall back to an unscoped secret from another shell\/session/);
  for (const name of ['VIN_PEPPER', 'RESEND_API_KEY', 'IDEAL_POSTCODES_API_KEY', 'INSTAGRAM_ACCESS_TOKEN', 'PRINTIFY_API_TOKEN', 'STRIPE_SECRET_KEY']) {
    assert.match(script, new RegExp(`for secret_name in[^\\n]*${name}`));
    assert.match(example, new RegExp(`${name}_STAGING`));
    assert.match(example, new RegExp(`${name}_PRODUCTION`));
  }
  assert.match(example, /STRIPE_SECRET_KEY_STAGING=sk_test_/);
  assert.match(example, /STRIPE_SECRET_KEY_PRODUCTION=sk_live_/);
  assert.match(example, /generated\/reconciled during `make infra-apply`/);
  assert.doesNotMatch(example, /(?:PRINTIFY|STRIPE)_WEBHOOK_SECRET_(?:STAGING|PRODUCTION)/);
});

test('local infrastructure selects the administrator list for the requested environment', function () {
  const root = mkdtempSync(join(tmpdir(), 'infra-admin-env-'));
  try {
    mkdirSync(join(root, 'scripts'), { recursive: true });
    mkdirSync(join(root, 'infra/opentofu/env'), { recursive: true });
    mkdirSync(join(root, 'bin'));
    copyFileSync(scriptPath, join(root, 'scripts/infra-env.sh'));
    writeFileSync(join(root, '.env'), 'FIREBASE_ADMIN_USERS_STAGING=stage@example.org\nFIREBASE_ADMIN_USERS_PRODUCTION=prod@example.org\n');
    for (const environment of ['staging', 'production']) {
      writeFileSync(join(root, 'infra/opentofu/env', environment + '.tfvars'), `environment = "${environment}"\n`);
    }
    writeFileSync(join(root, 'bin/gcloud'), '#!/bin/bash\nexit 0\n', { mode: 0o755 });
    writeFileSync(join(root, 'bin/tofu'), '#!/bin/bash\nif [[ "$*" == *"workspace show"* ]]; then echo "$ENV"; fi\nif [[ "$*" == *" apply "* ]]; then printf %s "$FIREBASE_ADMIN_USERS" > "$RESULT_PATH"; fi\n', { mode: 0o755 });
    for (const [environment, expected] of [['staging', 'stage@example.org'], ['production', 'prod@example.org']]) {
      const resultPath = join(root, 'result');
      const env = { ...process.env, PATH: join(root, 'bin') + ':' + process.env.PATH, ENV: environment, TFVARS: '', RESULT_PATH: resultPath };
      delete env.FIREBASE_ADMIN_USERS_STAGING;
      delete env.FIREBASE_ADMIN_USERS_PRODUCTION;
      const result = spawnSync(join(root, 'scripts/infra-env.sh'), ['apply'], { cwd: root, encoding: 'utf8', env });
      assert.equal(result.status, 0, result.stderr);
      assert.equal(readFileSync(resultPath, 'utf8'), expected);
      assert.equal((result.stdout + result.stderr).includes(expected), false);
    }
    writeFileSync(join(root, '.env'), '');
    const env = { ...process.env, PATH: join(root, 'bin') + ':' + process.env.PATH, ENV: 'staging', TFVARS: '', RESULT_PATH: join(root, 'result') };
    delete env.FIREBASE_ADMIN_USERS;
    delete env.FIREBASE_ADMIN_USERS_STAGING;
    const result = spawnSync(join(root, 'scripts/infra-env.sh'), ['apply'], { cwd: root, encoding: 'utf8', env });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /must contain at least one administrator/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('OpenTofu invokes a local webhook reconciler without placing provider secrets in state', function () {
  const tofu = readFileSync(resolve(repoRoot, 'infra/opentofu/modules/ipace-owners/main.tf'), 'utf8');
  const helper = readFileSync(resolve(repoRoot, 'functions/firebase-go/cmd/merchandise-webhooks/main.go'), 'utf8');
  const makefile = readFileSync(resolve(repoRoot, 'Makefile'), 'utf8');

  assert.match(tofu, /resource "terraform_data" "merchandise_webhooks"/);
  assert.match(tofu, /command = .*merchandise-webhooks/);
  assert.match(tofu, /MERCH_CONFIG\s+= var\.merchandise_config/);
  assert.match(tofu, /depends_on = \[\s*terraform_data\.local_secret_versions/);
  assert.match(helper, /func reconcileStripe/);
  assert.match(helper, /func reconcilePrintify/);
  assert.match(helper, /stripe-webhook-secret/);
  assert.match(helper, /printify-webhook-secret/);
  assert.match(tofu, /stripe-webhook-endpoint-id/);
  assert.match(tofu, /stripe-webhook-key-scope/);
  assert.match(makefile, /infra-apply: secret-version-bootstrap merchandise-webhook-tool/);
});

test('OpenTofu owns merchandise deployment variables without taking provider secrets as inputs', function () {
  const actions = readFileSync(resolve(repoRoot, 'infra/opentofu/modules/ipace-owners/github-actions.tf'), 'utf8');
  const envVariables = readFileSync(resolve(repoRoot, 'infra/opentofu/env/variables.tf'), 'utf8');
  const moduleVariables = readFileSync(resolve(repoRoot, 'infra/opentofu/modules/ipace-owners/variables.tf'), 'utf8');
  const ignore = readFileSync(resolve(repoRoot, '.gitignore'), 'utf8');

  assert.match(actions, /"MERCH_CONFIG_\$\{local\.github_actions_suffix\}"\s*=\s*var\.merchandise_config/);
  assert.match(actions, /"MERCH_SECRETS_ENABLED_\$\{local\.github_actions_suffix\}"\s*=\s*tostring\(var\.merchandise_secrets_enabled\)/);
  assert.match(envVariables, /variable "merchandise_config"/);
  assert.match(envVariables, /variable "merchandise_config_file"/);
  assert.match(readFileSync(resolve(repoRoot, 'infra/opentofu/env/main.tf'), 'utf8'), /data "local_file" "merchandise_config"/);
  assert.match(readFileSync(resolve(repoRoot, 'infra/opentofu/env/staging.tfvars.example'), 'utf8'), /merchandise_config_file\s*=\s*"merchandise-config\.staging\.json"/);
  assert.match(readFileSync(resolve(repoRoot, 'infra/opentofu/env/production.tfvars.example'), 'utf8'), /merchandise_config_file\s*=\s*"merchandise-config\.production\.json"/);
  assert.match(envVariables, /variable "merchandise_secrets_enabled"/);
  assert.match(moduleVariables, /Never put provider credentials or webhook signing secrets in this value/);
  assert.match(ignore, /merchandise-config\.staging\.json/);
  assert.match(ignore, /merchandise-config\.production\.json/);
  assert.doesNotMatch(envVariables, /variable "(?:stripe_secret|printify_api_token)/i);
});
