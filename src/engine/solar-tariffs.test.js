import { describe, it, expect } from 'vitest';
import products from './__fixtures__/octopus-products-2026-11-28.json';
import { pickSolarProducts, tariffCode, priceProfile, IOG_WINDOW, iogPriceProfile, buildTariff } from './solar-tariffs.js';

describe('pickSolarProducts', () => {
  it('picks the current product for each role', () => {
    expect(pickSolarProducts(products)).toEqual({
      flexible: 'VAR-22-11-01',
      go: 'GO-VAR-22-10-14',
      iog: 'IOG-SMB-VAR-26-11-04',
      fluxImport: 'FLUX-IMPORT-23-02-14',
      fluxExport: 'FLUX-EXPORT-23-02-14',
      outgoing: 'OUTGOING-VAR-24-10-26',
    });
  });
  it('returns null for a missing role', () => {
    const noFlux = products.filter((p) => !p.code.startsWith('FLUX-'));
    const r = pickSolarProducts(noFlux);
    expect(r.fluxImport).toBeNull();
    expect(r.fluxExport).toBeNull();
    expect(r.go).toBe('GO-VAR-22-10-14');
  });
  it('takes the latest available_from and skips business products', () => {
    const mk = (code, from, extra = {}) => ({ code, display_name: 'Flexible Octopus', direction: 'IMPORT', is_business: false, available_from: from, ...extra });
    const r = pickSolarProducts([mk('VAR-20-01-01', '2020-01-01T00:00:00Z'), mk('VAR-24-01-01', '2024-01-01T00:00:00Z'), mk('VAR-25-01-01', '2025-01-01T00:00:00Z', { is_business: true })]);
    expect(r.flexible).toBe('VAR-24-01-01');
  });
});

describe('tariffCode', () => {
  it('builds the single-register electricity code', () => {
    expect(tariffCode('GO-VAR-22-10-14', 'C')).toBe('E-1R-GO-VAR-22-10-14-C');
  });
});

describe('priceProfile', () => {
  const go = [
    { from: '2020-01-01T00:00:00Z', to: '2026-11-26T00:30:00Z', value: 34.5297 },
    { from: '2026-11-26T00:30:00Z', to: '2026-11-26T05:30:00Z', value: 9.4 },
    { from: '2026-11-26T05:30:00Z', to: null, value: 34.5297 },
  ];
  it('maps a winter day by London clock', () => {
    const p = priceProfile(go, '2026-11-26');
    expect(p).toHaveLength(48);
    p.forEach((v, i) => expect(v).toBe(i >= 1 && i <= 10 ? 9.4 : 34.5297));
  });
  it('shifts with BST when the window is in UTC', () => {
    const rates = [
      { from: '2026-07-01T00:00:00Z', to: '2026-07-01T00:30:00Z', value: 34.5297 },
      { from: '2026-07-01T00:30:00Z', to: '2026-07-01T05:30:00Z', value: 9.4 },
      { from: '2026-07-01T05:30:00Z', to: null, value: 34.5297 },
      { from: '2026-06-01T00:00:00Z', to: '2026-07-01T00:00:00Z', value: 34.5297 },
    ];
    const p = priceProfile(rates, '2026-07-01');
    p.forEach((v, i) => expect(v).toBe(i >= 3 && i <= 12 ? 9.4 : 34.5297));
  });
  it('returns null when a slot has no rate', () => {
    expect(priceProfile([{ from: '2026-11-26T00:00:00Z', to: '2026-11-26T12:00:00Z', value: 1 }], '2026-11-26')).toBeNull();
  });
  it('always returns 48 entries on a 46-slot day', () => {
    const p = priceProfile([{ from: '2020-01-01T00:00:00Z', to: null, value: 7 }], '2026-03-29');
    expect(p).toHaveLength(48);
    expect(p.every((v) => v === 7)).toBe(true);
  });
  it('returns 48 entries on a 50-slot day, first occurrence for the repeated hour', () => {
    // 2026-10-25: 01:00 BST = 00:00Z (first), 01:00 GMT = 01:00Z (second)
    const rates = [
      { from: '2020-01-01T00:00:00Z', to: '2026-10-25T01:00:00Z', value: 1 },
      { from: '2026-10-25T01:00:00Z', to: null, value: 2 },
    ];
    const p = priceProfile(rates, '2026-10-25');
    expect(p).toHaveLength(48);
    expect(p[2]).toBe(1);
    expect(p[3]).toBe(1);
    expect(p[4]).toBe(2);
  });
});

describe('buildTariff', () => {
  const flat = (v) => Array(48).fill(v);
  it('flags Flux cheap and peak slots', () => {
    const imp = flat(26.7752);
    for (let i = 4; i < 10; i++) imp[i] = 16.1662;
    for (let i = 32; i < 38; i++) imp[i] = 37.3843;
    const t = buildTariff({ id: 'flux', label: 'Flux', importPrices: imp, exportPrices: flat(20), standingPence: 50 });
    expect(t.cheap.flatMap((c, i) => (c ? [i] : []))).toEqual([4, 5, 6, 7, 8, 9]);
    expect(t.peak.flatMap((c, i) => (c ? [i] : []))).toEqual([32, 33, 34, 35, 36, 37]);
    expect(t.gridCharge).toBe(true);
    expect(t.peakExport).toBe(true);
    expect(t.needsHardware).toBe(true);
  });
  it('flat Flexible has no cheap or peak slots and no grid charging', () => {
    const t = buildTariff({ id: 'flexible', label: 'Flexible', importPrices: flat(27), exportPrices: flat(12), standingPence: 50 });
    expect(t.cheap.some(Boolean)).toBe(false);
    expect(t.peak.some(Boolean)).toBe(false);
    expect(t.gridCharge).toBe(false);
    expect(t.peakExport).toBe(false);
    expect(t.needsHardware).toBe(false);
  });
  it('copies input arrays', () => {
    const imp = flat(1);
    const t = buildTariff({ id: 'go', label: 'Go', importPrices: imp, exportPrices: flat(1), standingPence: 1 });
    imp[0] = 99;
    expect(t.importPrices[0]).toBe(1);
    expect(t.gridCharge).toBe(true);
  });
});

describe('iogPriceProfile', () => {
  it('uses the night rate 23:30-05:30', () => {
    expect(IOG_WINDOW).toEqual({ startSlot: 47, endSlot: 11 });
    const p = iogPriceProfile({ dayRate: 34.1553, nightRate: 9.9 });
    expect(p).toHaveLength(48);
    const night = p.flatMap((v, i) => (v === 9.9 ? [i] : []));
    expect(night).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 47]);
    expect(p.filter((v) => v === 34.1553)).toHaveLength(36);
  });
});
