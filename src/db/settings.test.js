import { resetDb } from './test-utils.js';
import { describe, it, expect, beforeEach } from 'vitest';
import { getSetting, setSetting, settings, SETTINGS_DEFAULTS, EXPENSES_VIEWS } from './settings.js';

beforeEach(resetDb);

describe('settings defaults', () => {
  it('returns documented defaults when unset', async () => {
    expect(await getSetting('safetyBufferPence')).toBe(20000);
    expect(await getSetting('everydaySpendPence')).toBe(0);
    expect(await getSetting('payoffStrategy')).toBe('avalanche');
    expect(await getSetting('payoffExtraPence')).toBe(0);
    expect(await getSetting('theme')).toBe('system');
    expect(await getSetting('privacyMode')).toBe(false);
    expect(await getSetting('currentBalancePence')).toBe(null);
    expect(await getSetting('balanceAsOf')).toBe(null);
    expect(await getSetting('lastExportAt')).toBe(null);
    expect(await getSetting('expensesView')).toBe('cards');
  });

  it('exposes the defaults table', () => {
    expect(SETTINGS_DEFAULTS.safetyBufferPence).toBe(20000);
  });
});

describe('set/get round-trip', () => {
  it('persists raw values and dispatches db:mutated', async () => {
    let fired = 0;
    const handler = () => { fired += 1; };
    window.addEventListener('db:mutated', handler);
    await setSetting('theme', 'dark');
    window.removeEventListener('db:mutated', handler);
    expect(fired).toBe(1);
    expect(await getSetting('theme')).toBe('dark');
  });

  it('pence stored raw; pounds convenience bridges', async () => {
    await settings.setSafetyBufferPounds(300);
    expect(await settings.getSafetyBufferPence()).toBe(30000);
    expect(await settings.getSafetyBufferPounds()).toBeCloseTo(300, 5);

    await settings.setCurrentBalancePounds(1250.75);
    expect(await settings.getCurrentBalancePence()).toBe(125075);
    expect(await settings.getCurrentBalancePounds()).toBeCloseTo(1250.75, 5);
  });

  it('currentBalancePounds returns null while unset', async () => {
    expect(await settings.getCurrentBalancePounds()).toBe(null);
  });
});

describe('expensesView', () => {
  it('defaults to cards and round-trips a valid view', async () => {
    expect(await settings.getExpensesView()).toBe('cards');
    await settings.setExpensesView('table');
    expect(await settings.getExpensesView()).toBe('table');
    await settings.setExpensesView('by-date');
    expect(await settings.getExpensesView()).toBe('by-date');
  });

  it('falls back to cards for an unknown value', async () => {
    await settings.setExpensesView('bogus');
    expect(await settings.getExpensesView()).toBe('cards');
  });

  it('exposes the default and the allowed views', async () => {
    expect(SETTINGS_DEFAULTS.expensesView).toBe('cards');
    expect(EXPENSES_VIEWS).toEqual(['cards', 'table', 'by-date']);
  });
});

describe('energy settings (design 2026-11-28)', () => {
  it('defaults to nothing configured and gas in m³', async () => {
    expect(await settings.getOctopusAccountNumber()).toBeNull();
    expect(await settings.getOctopusApiKey()).toBeNull();
    expect(await settings.getEnergyDirectDebitBillId()).toBeNull();
    expect(await getSetting('energyGasUnits')).toBe('m3');
  });

  it('trims and upper-cases the account number', async () => {
    await settings.setOctopusAccountNumber('  a-1234abcd ');
    expect(await settings.getOctopusAccountNumber()).toBe('A-1234ABCD');
  });

  it('trims the API key and stores blank as null', async () => {
    await settings.setOctopusApiKey('  sk_live_abc  ');
    expect(await settings.getOctopusApiKey()).toBe('sk_live_abc');
    await settings.setOctopusApiKey('   ');
    expect(await settings.getOctopusApiKey()).toBeNull();
  });

  it('only accepts m3 or kWh for gas units', async () => {
    await settings.setEnergyGasUnits('kWh');
    expect(await settings.getEnergyGasUnits()).toBe('kWh');
    await settings.setEnergyGasUnits('litres');
    expect(await settings.getEnergyGasUnits()).toBe('m3');
  });

  it('stores the linked bill id or null', async () => {
    await settings.setEnergyDirectDebitBillId(7);
    expect(await settings.getEnergyDirectDebitBillId()).toBe(7);
    await settings.setEnergyDirectDebitBillId(null);
    expect(await settings.getEnergyDirectDebitBillId()).toBeNull();
  });
});
