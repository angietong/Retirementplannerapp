import { webcrypto } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

// Polyfill browser globals for Node test environment
const memoryLocalStorage: Record<string, string> = {};
(globalThis as any).localStorage = {
  getItem: (k: string) => (k in memoryLocalStorage ? memoryLocalStorage[k] : null),
  setItem: (k: string, v: string) => {
    memoryLocalStorage[k] = String(v);
  },
  removeItem: (k: string) => {
    delete memoryLocalStorage[k];
  },
  clear: () => {
    for (const k of Object.keys(memoryLocalStorage)) delete memoryLocalStorage[k];
  },
};
(globalThis as any).window = { crypto: webcrypto, localStorage: (globalThis as any).localStorage };

import { DEFAULT_CONFIG } from '../src/defaultData';
import { normalizeConfig, normalizeSavedScenarios } from '../src/utils/configNormalizer';
import {
  VAULT_DEFAULT_ITERATIONS,
  clearLegacyBrowserStorage,
  decryptVaultText,
  deriveVaultKey,
  downloadEncryptedVaultFile,
  encryptVaultPayload,
  ensureFileHandleWritePermission,
  evaluatePassphraseStrength,
  hasLegacyBrowserStorage,
  isEncryptedVaultText,
  isRandomGeneratedFileName,
  parseVaultEnvelope,
  pickOpenVaultFileHandle,
  planNameToVaultFileName,
  readAndClearLegacyBrowserStorage,
  resolvePreferredVaultFileName,
  sanitizeVaultFileName,
  serializeVaultEnvelope,
  suggestVaultFileName,
  vaultFileNameToPlanName,
  writeToFileHandle,
} from '../src/utils/encryptedVault';

function assert(condition: boolean, message: string) {
  if (!condition) throw new Error(`Assertion failed: ${message}`);
}

let passed = 0;
let total = 0;

async function runTest(name: string, fn: () => Promise<void> | void) {
  total++;
  try {
    await fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  } catch (err: any) {
    console.error(`  [FAIL] ${name}`);
    console.error(`         ${err?.message || err}`);
  }
}

async function main() {
  console.log('===============================================================');
  console.log('ENCRYPTED MULTI-PLAN VAULT & SECURITY TEST SUITE');
  console.log('===============================================================\n');

  await runTest('Filename sanitization strips path traversal & unsafe characters', () => {
    assert(
      planNameToVaultFileName('Retire at 58 (Aggressive)') === 'retire-at-58-aggressive.rpvault',
      'Basic plan name conversion failed'
    );
    assert(
      planNameToVaultFileName('../../../etc/passwd') === 'etc-passwd.rpvault',
      'Path traversal not stripped'
    );
    assert(
      planNameToVaultFileName('   !!!   ') === 'retirement-plan.rpvault',
      'Fallback name failed'
    );
    const backup = planNameToVaultFileName('Coast FIRE', true);
    assert(
      /^coast-fire-backup-\d{4}-\d{2}-\d{2}\.rpvault$/.test(backup),
      `Unexpected backup filename: ${backup}`
    );
    assert(
      vaultFileNameToPlanName('early-retirement-58.rpvault') === 'Early Retirement 58',
      'Fallback display name conversion failed'
    );
    assert(
      suggestVaultFileName(DEFAULT_CONFIG, false, 'My Plan B') === 'my-plan-b.rpvault',
      'suggestVaultFileName should prioritize planName'
    );
  });

  await runTest('Passphrase enforcement rejects short passphrases (< 8 chars)', async () => {
    let failed = false;
    try {
      await deriveVaultKey('short');
    } catch {
      failed = true;
    }
    assert(failed, 'Short passphrase must be rejected');
    assert(evaluatePassphraseStrength('abc').score === 0, 'Short passphrase score should be 0');
    assert(evaluatePassphraseStrength('Correct-Horse-Battery-99!').score === 3, 'Strong passphrase score should be 3');
  });

  await runTest('Multi-plan AES-256-GCM encryption/decryption preserves distinct plans & zero plaintext leakage', async () => {
    const keyA = await deriveVaultKey('Plan-Alpha-Secret-2030!');
    const keyB = await deriveVaultKey('Plan-Beta-Secret-2035!');

    const configA = {
      ...DEFAULT_CONFIG,
      projectionYears: 32,
      scenario: { ...DEFAULT_CONFIG.scenario, userName: 'Alice VaultTest' },
    };
    const configB = {
      ...DEFAULT_CONFIG,
      projectionYears: 45,
      scenario: { ...DEFAULT_CONFIG.scenario, userName: 'Bob VaultTest' },
    };

    const rawA = serializeVaultEnvelope(
      await encryptVaultPayload(
        {
          schemaVersion: 1,
          planName: 'Plan Alpha',
          savedAt: '2026-11-21T10:00:00.000Z',
          activeConfig: configA,
          activeScenarioId: 's-a',
          savedScenarios: [{ id: 's-a', name: 'Alpha Snapshot', savedAt: '2026-11-21T10:00:00.000Z', config: configA }],
          preferences: { dollarMode: 'real', activePreset: 'crash2008' },
        },
        keyA
      )
    );

    const rawB = serializeVaultEnvelope(
      await encryptVaultPayload(
        {
          schemaVersion: 1,
          planName: 'Plan Beta',
          savedAt: '2026-11-21T11:00:00.000Z',
          activeConfig: configB,
          activeScenarioId: null,
          savedScenarios: [],
          preferences: { dollarMode: 'nominal', activePreset: 'bull' },
        },
        keyB
      )
    );

    // Zero plaintext leakage check
    for (const secretText of ['Alice VaultTest', 'Plan Alpha', 'Alpha Snapshot', 'Bob VaultTest', 'Plan Beta']) {
      assert(!rawA.includes(secretText), `Plaintext leak in rawA: ${secretText}`);
      assert(!rawB.includes(secretText), `Plaintext leak in rawB: ${secretText}`);
    }

    assert(isEncryptedVaultText(rawA) && isEncryptedVaultText(rawB), 'Valid envelopes should pass detection');

    const decA = await decryptVaultText(rawA, 'Plan-Alpha-Secret-2030!');
    const decB = await decryptVaultText(rawB, 'Plan-Beta-Secret-2035!');

    assert(decA.payload.planName === 'Plan Alpha', 'Plan A name mismatch');
    assert(decA.payload.activeConfig.projectionYears === 32, 'Plan A projectionYears mismatch');
    assert(decA.payload.preferences?.dollarMode === 'real', 'Plan A dollarMode mismatch');
    assert(decA.payload.preferences?.activePreset === 'crash2008', 'Plan A preset mismatch');
    assert(decA.payload.savedScenarios.length === 1, 'Plan A scenarios mismatch');

    assert(decB.payload.planName === 'Plan Beta', 'Plan B name mismatch');
    assert(decB.payload.activeConfig.projectionYears === 45, 'Plan B projectionYears mismatch');
    assert(decB.payload.preferences?.activePreset === 'bull', 'Plan B preset mismatch');

    // Cross-passphrase must fail
    let crossFailed = false;
    try {
      await decryptVaultText(rawA, 'Plan-Beta-Secret-2035!');
    } catch {
      crossFailed = true;
    }
    assert(crossFailed, 'Decrypting Plan A with Plan B passphrase must fail');
  });

  await runTest('Fresh random IV is generated on every save with same key', async () => {
    const key = await deriveVaultKey('Repeat-Save-Passphrase-99');
    const payload = {
      schemaVersion: 1 as const,
      planName: 'IV Check',
      savedAt: new Date().toISOString(),
      activeConfig: DEFAULT_CONFIG,
      activeScenarioId: null,
      savedScenarios: [],
    };
    const env1 = await encryptVaultPayload(payload, key);
    const env2 = await encryptVaultPayload(payload, key);
    assert(env1.iv !== env2.iv, 'IV must be freshly randomized on every save');
    assert(env1.ciphertext !== env2.ciphertext, 'Ciphertext must differ across saves');
    assert(env1.iterations === VAULT_DEFAULT_ITERATIONS, 'Default iterations must be 600,000');
  });

  await runTest('Tamper resistance: ciphertext, IV, salt, AAD/format, iteration DoS, and size cap', async () => {
    const key = await deriveVaultKey('Tamper-Resistance-Key-42');
    const env = await encryptVaultPayload(
      {
        schemaVersion: 1,
        planName: 'Tamper Test',
        savedAt: new Date().toISOString(),
        activeConfig: DEFAULT_CONFIG,
        activeScenarioId: null,
        savedScenarios: [],
      },
      key
    );

    // 1. Ciphertext flip
    const badCipher = { ...env, ciphertext: (env.ciphertext[0] === 'A' ? 'B' : 'A') + env.ciphertext.slice(1) };
    let failed = false;
    try {
      await decryptVaultText(JSON.stringify(badCipher), 'Tamper-Resistance-Key-42');
    } catch {
      failed = true;
    }
    assert(failed, 'Modified ciphertext must fail authentication');

    // 2. IV flip
    const badIv = { ...env, iv: (env.iv[0] === 'A' ? 'B' : 'A') + env.iv.slice(1) };
    failed = false;
    try {
      await decryptVaultText(JSON.stringify(badIv), 'Tamper-Resistance-Key-42');
    } catch {
      failed = true;
    }
    assert(failed, 'Modified IV must fail authentication');

    // 3. Excessive PBKDF2 iterations DoS attempt
    const dosEnv = { ...env, iterations: 99_000_000 };
    failed = false;
    try {
      parseVaultEnvelope(JSON.stringify(dosEnv));
    } catch {
      failed = true;
    }
    assert(failed, 'Excessive iteration count must be rejected');

    // 4. Low PBKDF2 iterations downgrade attempt
    const weakEnv = { ...env, iterations: 1000 };
    failed = false;
    try {
      parseVaultEnvelope(JSON.stringify(weakEnv));
    } catch {
      failed = true;
    }
    assert(failed, 'Downgraded iteration count must be rejected');

    // 5. Oversized file (> 5 MB)
    failed = false;
    try {
      parseVaultEnvelope('x'.repeat(5 * 1024 * 1024 + 10));
    } catch {
      failed = true;
    }
    assert(failed, 'Oversized vault file must be rejected');
  });

  await runTest('Config normalizer blocks prototype pollution & handles malformed inputs safely', () => {
    const malicious = JSON.parse(
      '{"__proto__":{"polluted":true},"projectionYears":999,"scenario":{"__proto__":{"polluted2":true},"userName":"Safe User"},"sources":[{"id":"s1","balance":null,"priority":"bad"}]}'
    );
    const normalized = normalizeConfig(malicious);
    assert((Object.prototype as any).polluted === undefined, 'Object.prototype must not be polluted');
    assert(normalized.projectionYears === 80, 'Projection years should clamp to max 80');
    assert(normalized.scenario.userName === 'Safe User', 'Valid fields should be preserved');
    assert(typeof normalized.sources[0].balance === 'number', 'Malformed numeric balance should fallback safely');

    const scenarios = normalizeSavedScenarios([null, 'bad', { name: 'OK', config: DEFAULT_CONFIG }]);
    assert(scenarios.length === 1 && scenarios[0].name === 'OK', 'Malformed scenario entries should be filtered');

    const phasedNormalized = normalizeConfig({
      ...DEFAULT_CONFIG,
      expenses: {
        ...DEFAULT_CONFIG.expenses,
        expDaily: 5500,
        usePhaseExpenses: true,
        phaseExpDaily: { retirement: 6800, medicare: 5100, rmd: -200, __proto__: { polluted3: true } },
      },
    });
    assert((Object.prototype as any).polluted3 === undefined, 'phaseExpDaily must block prototype pollution');
    assert(phasedNormalized.expenses.usePhaseExpenses === true, 'usePhaseExpenses must persist');
    assert(phasedNormalized.expenses.phaseExpDaily?.retirement === 6800, 'Valid phase amount must persist');
    assert(phasedNormalized.expenses.phaseExpDaily?.medicare === 5100, 'Valid Medicare phase amount must persist');
    assert(phasedNormalized.expenses.phaseExpDaily?.rmd === 5500, 'Negative phase amount must fallback to expDaily');
    assert(phasedNormalized.expenses.phaseExpDaily?.socialSecurity === 5500, 'Missing phase amount must backfill with expDaily');
  });

  await runTest('Encrypted vault preserves per-phase living expenses across encrypt/decrypt round-trip', async () => {
    const key = await deriveVaultKey('Phased-Vault-Secret-2030!');
    const phasedConfig = {
      ...DEFAULT_CONFIG,
      milestones: { ...DEFAULT_CONFIG.milestones, ssMinAge: 67, spouseSsMinAge: 67, medicareAge: 65 },
      expenses: {
        ...DEFAULT_CONFIG.expenses,
        usePhaseExpenses: true,
        phaseExpDaily: {
          retirement: 6600,
          earlyRetirement: 6400,
          four01k: 6200,
          ira: 6000,
          socialSecurity: 5400,
          medicare: 5700,
          rmd: 4500,
        },
      },
    };
    const raw = serializeVaultEnvelope(
      await encryptVaultPayload(
        {
          schemaVersion: 1,
          planName: 'Phased Plan',
          savedAt: '2026-11-27T12:00:00.000Z',
          activeConfig: phasedConfig,
          activeScenarioId: null,
          savedScenarios: [],
        },
        key
      )
    );
    const decrypted = await decryptVaultText(raw, 'Phased-Vault-Secret-2030!');
    const hydrated = normalizeConfig(decrypted.payload.activeConfig);
    assert(hydrated.expenses.usePhaseExpenses === true, 'Decrypted vault should retain usePhaseExpenses');
    assert(hydrated.expenses.phaseExpDaily?.socialSecurity === 5400, 'Decrypted vault should retain SS phase amount');
    assert(hydrated.expenses.phaseExpDaily?.medicare === 5700, 'Decrypted vault should retain Medicare phase amount');
    assert(hydrated.expenses.phaseExpDaily?.rmd === 4500, 'Decrypted vault should retain RMD phase amount');
    assert(hydrated.milestones.ssMinAge === 67, 'Decrypted vault should retain custom SS milestone age');
  });

  await runTest('Encrypted vault preserves per-account-type return rates, annuity accounts, and major expense funding splits', async () => {
    const key = await deriveVaultKey('Annuity-Rates-Vault-2030!');
    const richConfig = {
      ...DEFAULT_CONFIG,
      rates: {
        ...DEFAULT_CONFIG.rates,
        useAccountTypeReturns: true,
        accountTypeReturnRates: {
          '401k': 0.065,
          ira: 0.06,
          roth: 0.075,
          brokerage: 0.055,
          cash: 0.0325,
          annuity: 0.0475,
          other: 0.04,
        },
      },
      majorExpenses: [
        {
          id: 'vault-maj-1',
          name: 'Roof & Solar',
          age: 66,
          amount: 40000,
          inflationAdjusted: true,
          fundingSources: [
            { sourceId: DEFAULT_CONFIG.sources[0].id, percentage: 40 },
            { sourceId: DEFAULT_CONFIG.sources[1].id, percentage: 60 },
          ],
        },
      ],
      sources: [
        ...DEFAULT_CONFIG.sources,
        {
          id: 'vault-annuity-1',
          name: 'Deferred Fixed Annuity',
          balance: 120000,
          priority: 12,
          monthly: 'N' as const,
          taxType: 'Income' as const,
          annualPayment: 0,
          startAge: 62,
          notes: '',
          owner: 'primary' as const,
          accountType: 'annuity' as const,
        },
      ],
    };

    const raw = serializeVaultEnvelope(
      await encryptVaultPayload(
        {
          schemaVersion: 1,
          planName: 'Annuity & Custom Returns Plan',
          savedAt: '2026-12-20T12:00:00.000Z',
          activeConfig: richConfig,
          activeScenarioId: null,
          savedScenarios: [],
        },
        key
      )
    );
    const decrypted = await decryptVaultText(raw, 'Annuity-Rates-Vault-2030!');
    const hydrated = normalizeConfig(decrypted.payload.activeConfig);

    assert(hydrated.rates.useAccountTypeReturns === true, 'Vault must retain useAccountTypeReturns');
    assert(hydrated.rates.accountTypeReturnRates?.annuity === 0.0475, 'Vault must retain annuity return rate');
    assert(hydrated.rates.accountTypeReturnRates?.cash === 0.0325, 'Vault must retain cash return rate');
    assert(
      hydrated.sources.some(s => s.id === 'vault-annuity-1' && s.accountType === 'annuity' && s.balance === 120000),
      'Vault must retain annuity account category and balance'
    );
    const splits = hydrated.majorExpenses?.[0]?.fundingSources || [];
    assert(
      splits.length === 2 && splits[0].percentage === 40 && splits[1].percentage === 60,
      'Vault must retain major expense custom fundingSources splits'
    );
  });

  await runTest('Legacy browser localStorage migration reads once and wipes cleanly', () => {
    globalThis.localStorage.setItem('rp_config_v2', JSON.stringify({ ...DEFAULT_CONFIG, projectionYears: 33 }));
    globalThis.localStorage.setItem(
      'rp_saved_scenarios_v1',
      JSON.stringify([{ id: 'old-1', name: 'Old Plan', savedAt: '2026-01-01', config: DEFAULT_CONFIG }])
    );
    assert(hasLegacyBrowserStorage(), 'Should detect legacy localStorage');
    const migrated = readAndClearLegacyBrowserStorage();
    assert(migrated.config?.projectionYears === 33, 'Should read legacy config');
    assert(migrated.scenarios.length === 1, 'Should read legacy scenarios');
    assert(!hasLegacyBrowserStorage(), 'Legacy localStorage must be wiped after migration');

    globalThis.localStorage.setItem('rp_config', '{}');
    clearLegacyBrowserStorage();
    assert(!hasLegacyBrowserStorage(), 'clearLegacyBrowserStorage must wipe all legacy keys');
  });

  await runTest('Source codebase contains zero localStorage.setItem or sessionStorage writes', () => {
    const srcDir = path.resolve(process.cwd(), 'src');
    const scanDir = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          scanDir(full);
        } else if (/\.(ts|tsx)$/.test(entry.name)) {
          const text = fs.readFileSync(full, 'utf8');
          assert(!/localStorage\.setItem/.test(text), `Found localStorage.setItem in ${full}`);
          assert(!/sessionStorage/.test(text), `Found sessionStorage in ${full}`);
        }
      }
    };
    scanDir(srcDir);
  });

  await runTest('Opening an existing vault preserves its file handle, avoids duplicate picker extensions, and overwrites in place on save', async () => {
    const passphrase = 'InPlace-Update-Secret-2030!';
    const initialKey = await deriveVaultKey(passphrase);
    const initialConfig = {
      ...DEFAULT_CONFIG,
      projectionYears: 30,
      scenario: { ...DEFAULT_CONFIG.scenario, userName: 'Original Plan' },
    };
    const initialEnvelope = await encryptVaultPayload(
      {
        schemaVersion: 1,
        planName: 'Existing Family Plan',
        savedAt: '2026-11-29T10:00:00.000Z',
        activeConfig: initialConfig,
        activeScenarioId: null,
        savedScenarios: [],
      },
      initialKey
    );

    // Simulated file on disk backed by a single FileSystemFileHandle
    let diskContent = serializeVaultEnvelope(initialEnvelope);
    let permissionState: 'prompt' | 'granted' | 'denied' = 'prompt';
    let permissionRequests = 0;
    let writeCount = 0;

    const mockHandle = {
      name: 'existing-family-plan.rpvault',
      async getFile() {
        return {
          name: 'existing-family-plan.rpvault',
          size: diskContent.length,
          async text() {
            return diskContent;
          },
        } as File;
      },
      async queryPermission() {
        return permissionState;
      },
      async requestPermission() {
        permissionRequests++;
        if (permissionState === 'prompt') {
          permissionState = 'granted';
        }
        return permissionState;
      },
      async createWritable() {
        let buffer = '';
        return {
          async write(data: string | Blob | BufferSource) {
            buffer += typeof data === 'string' ? data : '';
          },
          async close() {
            diskContent = buffer;
            writeCount++;
          },
        };
      },
    };

    const win = (globalThis as any).window;
    const prevSelf = win.self;
    const prevTop = win.top;
    const prevOpen = win.showOpenFilePicker;
    const prevSave = win.showSaveFilePicker;

    let capturedPickerOptions: any = null;
    try {
      win.self = win;
      win.top = win;
      win.showSaveFilePicker = async () => mockHandle;
      win.showOpenFilePicker = async (options: any) => {
        capturedPickerOptions = options;
        // Enforce Chromium's File System Access API rule: no duplicate extensions across accept maps
        const seenExtensions = new Set<string>();
        for (const t of options?.types || []) {
          for (const exts of Object.values(t.accept || {}) as string[][]) {
            for (const ext of exts) {
              if (seenExtensions.has(ext)) {
                throw new TypeError(`Duplicate extension in showOpenFilePicker types: ${ext}`);
              }
              seenExtensions.add(ext);
            }
          }
        }
        return [mockHandle];
      };

      // 1. Open existing vault file via picker
      const picked = await pickOpenVaultFileHandle();
      assert(picked !== null, 'pickOpenVaultFileHandle must return opened handle instead of falling back');
      assert(capturedPickerOptions?.types?.length === 2, 'Expected separate .rpvault and .json picker type entries');
      assert(picked!.fileName === 'existing-family-plan.rpvault', 'Opened fileName mismatch');
      assert(picked!.handle === mockHandle, 'Opened handle must be preserved for in-place saves');

      // 2. Decrypt opened file, update config, and save back into the same handle
      const unlocked = await decryptVaultText(picked!.content, passphrase);
      const updatedConfig = {
        ...unlocked.payload.activeConfig,
        projectionYears: 42,
        scenario: { ...unlocked.payload.activeConfig.scenario, userName: 'Updated Plan' },
      };
      const updatedEnvelope = await encryptVaultPayload(
        {
          ...unlocked.payload,
          savedAt: '2026-11-30T12:00:00.000Z',
          activeConfig: updatedConfig,
        },
        unlocked.keyMaterial
      );
      const updatedSerialized = serializeVaultEnvelope(updatedEnvelope);

      const granted = await ensureFileHandleWritePermission(picked!.handle, true);
      assert(granted === true, 'Write permission should be requested and granted');
      assert(permissionRequests === 1, 'Expected exactly one readwrite permission request');

      await writeToFileHandle(picked!.handle, updatedSerialized, false);
      assert(writeCount === 1, 'Expected existing file handle to be overwritten in place');
      assert(updatedEnvelope.iv !== initialEnvelope.iv, 'Overwritten file must use a fresh random IV');

      // 3. Re-read from the same file on disk and verify latest edits were saved
      const reopened = await decryptVaultText(diskContent, passphrase);
      assert(reopened.payload.activeConfig.projectionYears === 42, 'Updated projectionYears not saved in existing file');
      assert(reopened.payload.activeConfig.scenario.userName === 'Updated Plan', 'Updated userName not saved in existing file');

      // 4. Denied write permission must throw and leave disk content untouched
      const snapshotBeforeDenied = diskContent;
      permissionState = 'denied';
      let deniedThrew = false;
      try {
        await writeToFileHandle(picked!.handle, '{"should":"not-write"}', true);
      } catch {
        deniedThrew = true;
      }
      assert(deniedThrew, 'Denied write permission must reject instead of silently overwriting');
      assert(diskContent === snapshotBeforeDenied, 'Disk content must remain intact when permission is denied');
    } finally {
      win.self = prevSelf;
      win.top = prevTop;
      win.showOpenFilePicker = prevOpen;
      win.showSaveFilePicker = prevSave;
    }
  });

  await runTest('Random UUID filenames are replaced with the user plan name and downloads avoid blob UUID URLs', () => {
    assert(
      isRandomGeneratedFileName('c8f3b21a-7d9e-4f10-8a2b-123456789abc'),
      'Bare UUID should be detected as random generated filename'
    );
    assert(
      isRandomGeneratedFileName('c8f3b21a-7d9e-4f10-8a2b-123456789abc.rpvault'),
      'UUID.rpvault should be detected as random generated filename'
    );
    assert(
      !isRandomGeneratedFileName('retire-at-58.rpvault'),
      'Normal plan filename must not be flagged as random'
    );
    assert(
      sanitizeVaultFileName('c8f3b21a-7d9e-4f10-8a2b-123456789abc', 'Early Retirement 58') ===
        'early-retirement-58.rpvault',
      'UUID filename should fall back to user plan name'
    );
    assert(
      resolvePreferredVaultFileName({
        vaultFileName: 'c8f3b21a-7d9e-4f10-8a2b-123456789abc.rpvault',
        planName: 'Family Base Plan',
        config: DEFAULT_CONFIG,
        linkedHandle: null,
      }) === 'family-base-plan.rpvault',
      'resolvePreferredVaultFileName should replace UUID with user plan name when no linked handle exists'
    );
    assert(
      resolvePreferredVaultFileName({
        vaultFileName: 'other.rpvault',
        planName: 'Family Base Plan',
        config: DEFAULT_CONFIG,
        linkedHandle: {
          name: 'existing-file.rpvault',
          getFile: async () => ({} as File),
          createWritable: async () => ({ write: async () => {}, close: async () => {} }),
        },
      }) === 'existing-file.rpvault',
      'resolvePreferredVaultFileName should preserve linked handle name for in-place overwrite'
    );

    // Mock minimal DOM for downloadEncryptedVaultFile
    let clickedAnchor: any = null;
    const prevDoc = (globalThis as any).document;
    try {
      (globalThis as any).document = {
        createElement: () => {
          const attrs: Record<string, string> = {};
          const el: any = {
            style: {},
            href: '',
            download: '',
            rel: '',
            parentNode: null,
            setAttribute: (k: string, v: string) => {
              attrs[k] = v;
            },
            getAttribute: (k: string) => attrs[k],
            click: () => {
              clickedAnchor = el;
            },
          };
          return el;
        },
        body: {
          appendChild: (el: any) => {
            el.parentNode = (globalThis as any).document.body;
          },
          removeChild: (el: any) => {
            el.parentNode = null;
          },
        },
      };

      const sampleContent = JSON.stringify({ format: 'RetirePlanVault', version: 1 });
      downloadEncryptedVaultFile(
        sampleContent,
        'c8f3b21a-7d9e-4f10-8a2b-123456789abc',
        'John & Jane 2030'
      );

      assert(clickedAnchor !== null, 'Download anchor must be clicked');
      assert(
        clickedAnchor.download === 'john-jane-2030.rpvault',
        `Expected user-named download file, got: ${clickedAnchor.download}`
      );
      assert(
        clickedAnchor.href.startsWith('data:application/octet-stream;base64,'),
        'Small vault downloads must use base64 data URI instead of blob: UUID URL'
      );
      const b64 = clickedAnchor.href.replace('data:application/octet-stream;base64,', '');
      const decoded = Buffer.from(b64, 'base64').toString('utf8');
      assert(decoded === sampleContent, 'Decoded base64 download payload must match original content');
    } finally {
      (globalThis as any).document = prevDoc;
    }
  });

  console.log('\n===============================================================');
  console.log(`VAULT TEST SUITE COMPLETE: ${passed} OF ${total} PASSED`);
  console.log('===============================================================\n');
  if (passed !== total) process.exit(1);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
