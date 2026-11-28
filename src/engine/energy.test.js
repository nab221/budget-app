import { describe, it, expect } from 'vitest';
import {
  parseTariffCode,
  isIntelligentGo,
  m3ToKWh,
  londonDay,
  periodRange,
  shiftPeriod,
  comparisonRange,
  percentChange,
} from './energy.js';

describe('parseTariffCode', () => {
  it('splits a single-register electricity tariff code', () => {
    expect(parseTariffCode('E-1R-VAR-22-11-01-C')).toEqual({
      fuel: 'electricity',
      registers: 1,
      product: 'VAR-22-11-01',
      region: 'C',
    });
  });

  it('recognises gas tariffs', () => {
    expect(parseTariffCode('G-1R-VAR-22-11-01-C').fuel).toBe('gas');
  });

  it('reads the register count (Economy 7 is 2)', () => {
    expect(parseTariffCode('E-2R-VAR-22-11-01-A').registers).toBe(2);
  });

  it('keeps hyphenated product codes whole', () => {
    expect(parseTariffCode('E-1R-INTELLI-VAR-22-10-14-C').product).toBe('INTELLI-VAR-22-10-14');
  });
});

describe('isIntelligentGo', () => {
  it('matches Intelligent Octopus Go products', () => {
    expect(isIntelligentGo('INTELLI-VAR-22-10-14')).toBe(true);
    expect(isIntelligentGo('IOG-SMB-VAR-26-11-04')).toBe(true);
  });

  it('does not match Flexible Octopus', () => {
    expect(isIntelligentGo('VAR-22-11-01')).toBe(false);
  });
});

describe('m3ToKWh', () => {
  it('applies the UK bill formula with CV 39.5', () => {
    expect(m3ToKWh(100)).toBeCloseTo(1122.06, 2);
  });
});

describe('londonDay', () => {
  it('uses BST in summer (23:00Z is the next London day)', () => {
    expect(londonDay('2026-06-30T23:00:00Z')).toBe('2026-07-01');
  });

  it('uses GMT in winter', () => {
    expect(londonDay('2026-12-31T23:30:00Z')).toBe('2026-12-31');
  });

  it('accepts offset timestamps as Octopus returns them', () => {
    expect(londonDay('2026-07-01T00:00:00+01:00')).toBe('2026-07-01');
  });
});

describe('periodRange / shiftPeriod', () => {
  it('gives a month as [first, first of next)', () => {
    expect(periodRange('month', '2026-10')).toEqual({ from: '2026-10-01', to: '2026-11-01' });
    expect(periodRange('month', '2026-12')).toEqual({ from: '2026-12-01', to: '2027-01-01' });
  });

  it('gives a calendar year', () => {
    expect(periodRange('year', '2026')).toEqual({ from: '2026-01-01', to: '2027-01-01' });
  });

  it('shifts months across a year boundary and years', () => {
    expect(shiftPeriod('month', '2026-01', -1)).toBe('2025-12');
    expect(shiftPeriod('month', '2026-12', 1)).toBe('2027-01');
    expect(shiftPeriod('year', '2026', 1)).toBe('2027');
  });
});

describe('comparisonRange', () => {
  it('uses the whole same month last year for a finished month', () => {
    expect(comparisonRange('month', '2026-10', '2026-11-28')).toEqual({ from: '2025-10-01', to: '2025-11-01' });
  });

  it('truncates to the elapsed days for the month in progress', () => {
    expect(comparisonRange('month', '2026-11', '2026-11-28')).toEqual({ from: '2025-11-01', to: '2025-11-28' });
  });

  it('truncates the year in progress', () => {
    expect(comparisonRange('year', '2026', '2026-11-28')).toEqual({ from: '2025-01-01', to: '2025-11-28' });
  });

  it('clamps 29 Feb to 28 Feb in the earlier year', () => {
    expect(comparisonRange('month', '2028-02', '2028-02-29')).toEqual({ from: '2027-02-01', to: '2027-02-28' });
  });
});

describe('percentChange', () => {
  it('returns the percentage change', () => {
    expect(percentChange(110, 100)).toBeCloseTo(10);
  });

  it('is null when there is nothing to compare with', () => {
    expect(percentChange(5, 0)).toBeNull();
    expect(percentChange(5, null)).toBeNull();
  });
});
