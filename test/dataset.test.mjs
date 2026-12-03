import assert from 'node:assert/strict';
import test from 'node:test';

import { loadCatalog, loadStore, WowApiStore } from '../src/data-store.mjs';

const store = await loadStore();

test('selects the pinned latest retail dataset by default', () => {
  assert.ok(Number.parseInt(store.info().source.version, 10) >= 12);
  assert.ok(store.info().source.commit);
  assert.ok(store.info().stats.functions > 4000);
});

test('contains 12.1 APIs and omits a removed API', () => {
  if (!store.info().source.version.startsWith('12.1.')) return;
  assert.equal(store.lookup('C_UnitAuras.GetHiddenGroupBuffs', 'function').length, 1);
  assert.equal(store.lookup('C_UnitAuras.TriggerPrivateAuraShowDispelType', 'function').length, 0);
  assert.equal(store.lookup('C_Discord', 'system')[0].entry.name, 'Discord');
});

test('normalizes Blizzard ScriptObject names and includes intrinsic widgets', () => {
  const frame = store.lookup('Frame', 'widget')[0].entry;
  assert.equal(frame.metadata.BlizzardSystemName, 'SimpleFrameAPI');
  assert.ok(store.widget('Frame').methods.some((method) => method.fullName === 'ScriptRegion:SetScript'));
  assert.equal(store.lookup('Frame:SetScript', 'function')[0].entry.fullName, 'ScriptRegion:SetScript');
  if (!store.info().source.version.startsWith('12.1.')) return;
  const auraContainer = store.lookup('AuraContainer', 'widget')[0].entry;
  assert.ok(auraContainer.methods.some((method) => method.fullName === 'AuraContainer:SetUnit'));
  assert.equal(auraContainer.methods.find((method) => method.name === 'SetUnit').sourceKind, 'framexml');
});

test('preserves 12.1 security metadata on functions and values', () => {
  if (!store.info().source.version.startsWith('12.1.')) return;
  const restricted = store.lookup('C_UnitAuras.GetAuraDataByIndex', 'function')[0].entry;
  assert.equal(restricted.metadata.RequiresUnitAuraAccess, true);
  assert.ok(store.restrictions('GetAuraDataByIndex').some((entry) => entry.fullName === restricted.fullName));

  const conditional = store.dataset.functions.find((entry) => (
    JSON.stringify([entry.arguments, entry.returns]).includes('ConditionalSecretContents')
  ));
  assert.ok(conditional, 'expected parameter or return-level ConditionalSecretContents metadata');
});

test('exposes enum values and event payloads', () => {
  const enumEntry = store.lookup('Enum.SpellBookSpellBank', 'enumeration')[0].entry;
  assert.ok(enumEntry.fields.some((field) => field.Name === 'Player'));
  const event = store.lookup('UNIT_AURA', 'event')[0].entry;
  assert.ok(event.payload.some((field) => field.Name === 'unitTarget'));
});

test('restriction search handles positive and negative policy flags', () => {
  const methods = [
    ['AllowsHooks', { SecureHooksAllowed: true }],
    ['DisallowsHooks', { SecureHooksAllowed: false }],
    ['NeedsSecureEnvironment', { Environment: 'SecureOnly' }],
    ['AllEnvironments', { Environment: 'All' }],
    ['HasNoRestrictions', { HasRestrictions: false }],
  ].map(([name, metadata]) => ({ name, fullName: name, metadata, arguments: [], returns: [] }));
  const fixture = new WowApiStore({ ...store.dataset, functions: methods });
  assert.deepEqual(fixture.restrictions().map((entry) => entry.fullName), ['DisallowsHooks', 'NeedsSecureEnvironment']);
});

for (const channel of ['retail', 'forever']) {
  test(`${channel} lookups preserve enum, event and widget identities`, async () => {
    const catalog = await loadCatalog(undefined, { channel });
    const current = await catalog.store();
    assert.deepEqual(current.lookup('Enum.UnitStat'), []);
    assert.equal(current.lookup('UnitStat')[0].entry.fullName, 'UnitStat');
    assert.equal(current.lookup('enum.spellbookspellbank')[0].entryKind, 'enumeration');
    const event = current.lookup('ACCOUNT_CHARACTER_CURRENCY_DATA_RECEIVED', 'event')[0].entry;
    assert.strictEqual(current.lookup('C_CurrencyInfo.ACCOUNT_CHARACTER_CURRENCY_DATA_RECEIVED', 'event')[0]?.entry, event);
    const system = current.lookup('C_CurrencyInfo', 'system')[0].entry;
    assert.strictEqual(current.lookup(`${system.kind}:${system.namespace}:${system.name}`, 'system')[0]?.entry, system);
    assert.equal(current.lookup(' Frame : SetScript ', 'function')[0]?.entry.fullName, 'ScriptRegion:SetScript');
    assert.equal(current.lookup('Frame.SetScript', 'function', { allowShortNames: false })[0]?.entry.fullName, 'ScriptRegion:SetScript');
    const spacing = current.lookup('FontString:SetSpacing', 'function', { allowShortNames: false })[0].entry;
    assert.equal(spacing.sourceKind, 'blizzard-documentation');
    assert.strictEqual(current.lookup('FontString.SetSpacing', 'function', { allowShortNames: false })[0]?.entry, spacing);
    assert.deepEqual(current.lookup('UnknownWidget.SetSpacing', 'function'), []);
    for (const [name, kind] of [
      ['Enum.SpellBookSpellBank', 'enumeration'],
      ['C_CurrencyInfo.ACCOUNT_CHARACTER_CURRENCY_DATA_RECEIVED', 'event'],
      ['Frame:SetScript', 'function'],
      ['FontString.SetSpacing', 'function'],
    ]) {
      const [match] = current.search(name, { kind });
      assert.equal(match?.rank, 0, name);
      assert.strictEqual(match.entry, current.lookup(name, kind)[0].entry);
    }
  });

  test(`${channel} search ranks an exact namespace system ahead of its members`, async () => {
    const catalog = await loadCatalog(undefined, { channel });
    const current = await catalog.store();
    const [system] = current.search('C_UnitAuras', { limit: 1 });
    assert.equal(system?.entryKind, 'system');
    assert.strictEqual(system.entry, current.lookup('C_UnitAuras', 'system')[0].entry);

    for (const kind of ['function', 'event', 'structure']) {
      const members = current.search('C_AccountStore', { kind });
      assert.ok(members.some(({ entry }) => entry.namespace === 'C_AccountStore'), kind);
    }
  });

  test(`${channel} resolves Blizzard ScriptObject method aliases with canonical signatures`, async () => {
    const catalog = await loadCatalog(undefined, { channel });
    const current = await catalog.store();
    const slider = current.widget('Slider', false);
    for (const owner of ['SimpleSlider', 'SimpleSliderAPI']) {
      assert.strictEqual(current.widget(owner, false), slider);
      assert.strictEqual(current.lookup(owner, 'widget', { allowShortNames: false })[0]?.entry, slider);
      assert.strictEqual(current.search(owner, { kind: 'widget', limit: 1 })[0]?.entry, slider);
      assert.ok(current.widget(owner).methods.some((method) => method.fullName === 'ScriptRegion:SetScript'));
      assert.deepEqual(current.restrictions(`${owner}.SetOrientation`), current.restrictions('Slider:SetOrientation'));
    }
    for (const [method, argument] of [
      ['SetOrientation', { Name: 'orientation', Type: 'Orientation', Nilable: false }],
      ['SetThumbTexture', { Name: 'asset', Type: 'TextureAsset', Nilable: false }],
    ]) {
      const canonical = current.lookup(`Slider:${method}`, 'function')[0].entry;
      assert.equal(canonical.sourceKind, 'blizzard-documentation');
      assert.deepEqual(canonical.arguments, [argument]);
      for (const name of [`Slider.${method}`, `SimpleSlider.${method}`, `SimpleSliderAPI.${method}`, `simplesliderapi:${method}`]) {
        assert.strictEqual(current.lookup(name, 'function', { allowShortNames: false })[0]?.entry, canonical, name);
        const [match] = current.search(name, { kind: 'function', limit: 1 });
        assert.equal(match?.rank, 0, name);
        assert.strictEqual(match.entry, canonical, name);
      }
    }
    assert.deepEqual(current.lookup('SimpleSliderAP.SetOrientation', 'function'), []);
    assert.deepEqual(current.lookup('SimpleSliderAPI.SetOrientatio', 'function'), []);
  });

  test(`${channel} search ranks an exact global ahead of qualified short names`, async () => {
    const catalog = await loadCatalog(undefined, { channel });
    const current = await catalog.store();
    const matches = current.search('GetInstanceInfo', { kind: 'function', limit: 3 });
    assert.equal(matches[0]?.entry.fullName, 'GetInstanceInfo');
    assert.ok(matches.some(({ entry }) => entry.fullName === 'C_Commentator.GetInstanceInfo'));
  });
}

test('prioritizes exact namespace declarations over a widget dot alias', () => {
  const namespaceFunction = { ...store.lookup('FontString:SetSpacing', 'function')[0].entry,
    fullName: 'FontString.SetSpacing', namespace: 'FontString', owner: null, kind: 'function' };
  const shadowed = new WowApiStore({ ...store.dataset, functions: [...store.dataset.functions, namespaceFunction] });
  assert.strictEqual(shadowed.lookup('FontString.SetSpacing', 'function')[0].entry, namespaceFunction);
  assert.strictEqual(shadowed.search('FontString.SetSpacing', { kind: 'function', limit: 1 })[0].entry, namespaceFunction);
  assert.equal(shadowed.lookup('FontString:SetSpacing', 'function')[0].entry.kind, 'method');
});

test('preserves exact namespace declarations and declines ambiguous ScriptObject aliases', () => {
  const slider = store.widget('Slider', false);
  const orientation = store.lookup('Slider:SetOrientation', 'function')[0].entry;
  const namespaceFunction = { ...orientation, fullName: 'SimpleSliderAPI.SetOrientation',
    namespace: 'SimpleSliderAPI', owner: null, kind: 'function', metadata: {} };
  const shadowed = new WowApiStore({ ...store.dataset,
    functions: [...store.dataset.functions, namespaceFunction] });
  assert.strictEqual(shadowed.lookup('SimpleSliderAPI.SetOrientation', 'function')[0].entry, namespaceFunction);
  assert.strictEqual(shadowed.search('SimpleSliderAPI.SetOrientation', { limit: 1 })[0].entry, namespaceFunction);
  assert.strictEqual(shadowed.lookup('SimpleSliderAPI:SetOrientation', 'function')[0]?.entry, orientation);
  assert.deepEqual(shadowed.restrictions('SimpleSliderAPI.SetOrientation'), []);
  assert.deepEqual(shadowed.restrictions('SimpleSliderAPI:SetOrientation'), [orientation]);

  const ambiguous = new WowApiStore({ ...store.dataset, widgets: [...store.dataset.widgets,
    { ...slider, name: 'AnotherSlider' }] });
  assert.deepEqual(ambiguous.lookup('SimpleSlider.SetOrientation', 'function'), []);
  assert.deepEqual(ambiguous.lookup('SimpleSliderAPI.SetOrientation', 'function'), []);
  assert.deepEqual(ambiguous.lookup('SimpleSliderAPI', 'widget'), []);
  assert.equal(ambiguous.widget('SimpleSliderAPI'), undefined);
  assert.ok(!ambiguous.search('SimpleSliderAPI.SetOrientation', { kind: 'function' }).some(({ rank }) => rank === 0));
  assert.strictEqual(ambiguous.lookup('Slider.SetOrientation', 'function')[0]?.entry, orientation);
});
