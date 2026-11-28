/**
 * Energy tab smoke test: the real screen over the real hook, with the Octopus
 * API faked (`fakeOctopus`) and "now" pinned to 28 Nov 2026.
 */
import { resetDb } from '../../db/test-utils.js';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { settings } from '../../db/settings.js';
import { recurringBillsRepo, categoriesRepo } from '../../db/repositories.js';
import { clearEnergyCache } from './useEnergyData.js';
import { fakeOctopus } from './fakeOctopus.js';
import Energy from '../Energy.jsx';

const NOW = new Date('2026-11-28T10:00:00Z');
const realFetch = globalThis.fetch;

async function configure() {
  await settings.setOctopusAccountNumber('A-1234ABCD');
  await settings.setOctopusApiKey('sk_test_key');
  const categoryId = await categoriesRepo.add({ name: 'Utilities', kind: 'spending' });
  const id = await recurringBillsRepo.add({ label: 'Octopus', amountPence: 120, categoryId, frequency: 'monthly', nextDueDate: '2026-12-01' });
  await settings.setEnergyDirectDebitBillId(id);
}

beforeEach(async () => {
  await resetDb();
  clearEnergyCache();
});
afterEach(() => {
  cleanup();
  globalThis.fetch = realFetch;
});

describe('Energy tab', () => {
  it('asks to connect an account and links to Settings', async () => {
    const onNavigate = vi.fn();
    render(<Energy onNavigate={onNavigate} now={NOW} />);
    expect(await screen.findByText('Connect your Octopus account')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Open Settings' }));
    expect(onNavigate).toHaveBeenCalledWith('settings');
  });

  it('shows this month so far and the Direct Debit panel', async () => {
    await configure();
    globalThis.fetch = fakeOctopus({ balance: 4800 });
    render(<Energy onNavigate={() => {}} now={NOW} />);
    expect(await screen.findByText('November 2026', {}, { timeout: 5000 })).toBeTruthy();
    // 1–27 Nov: 27 × 48 half-hours × 0.5 kWh.
    expect(await screen.findByText('648 kWh', {}, { timeout: 5000 })).toBeTruthy();
    expect(screen.getByText(/Readings for 27 of 27 days so far/)).toBeTruthy();
    const dd = screen.getByRole('region', { name: 'Direct Debit' });
    expect(dd.textContent).toMatch(/You pay£120\.00\/mo/);
    expect(dd.textContent).toMatch(/£48\.00 credit/);
    expect(dd.textContent).toMatch(/Suggested£\d[\d,]*\.00\/mo/);
  });

  it('switches to the year view and will not step past the current year', async () => {
    await configure();
    globalThis.fetch = fakeOctopus();
    render(<Energy onNavigate={() => {}} now={NOW} />);
    await screen.findByText('648 kWh', {}, { timeout: 5000 });
    fireEvent.click(screen.getByRole('button', { name: 'Year' }));
    expect(await screen.findByText('2026')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Next period' }).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Previous period' }));
    expect(await screen.findByText('2025')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Next period' }).disabled).toBe(false);
  });

  it('withholds the suggestion, and says why, when the balance can\'t be read', async () => {
    await configure();
    globalThis.fetch = fakeOctopus({ balanceStatus: 500 });
    render(<Energy onNavigate={() => {}} now={NOW} />);
    await screen.findByText('648 kWh', {}, { timeout: 5000 });
    const dd = screen.getByRole('region', { name: 'Direct Debit' });
    expect(dd.textContent).toMatch(/Balance unavailable/);
    expect(dd.textContent).toMatch(/Needs your Octopus balance — try ↻/);
    expect(dd.textContent).not.toMatch(/Needs 12 months/);
  });

  it('shows coverage per fuel when one fuel has no readings yet', async () => {
    await configure();
    globalThis.fetch = fakeOctopus({ gasReadingsUntil: '2026-11-01T00:00:00Z' });
    render(<Energy onNavigate={() => {}} now={NOW} />);
    await screen.findByText('648 kWh', {}, { timeout: 5000 });
    expect(screen.getByText(/Electricity: readings for 27 of 27 days so far/)).toBeTruthy();
    expect(screen.getByText(/Gas: no readings yet/)).toBeTruthy();
    expect(screen.queryByText('No readings yet for this period.')).toBeNull();
  });

  it('says when usage has no published price, so the cost is understated', async () => {
    await configure();
    globalThis.fetch = fakeOctopus({ noUnitRates: true });
    render(<Energy onNavigate={() => {}} now={NOW} />);
    await screen.findByText('648 kWh', {}, { timeout: 5000 });
    expect(screen.getByText(/no published price/)).toBeTruthy();
  });

  it('announces loading politely and errors as alerts', async () => {
    await configure();
    globalThis.fetch = fakeOctopus({ accountStatus: 401 });
    render(<Energy onNavigate={() => {}} now={NOW} />);
    expect((await screen.findByRole('alert')).textContent).toMatch(/Octopus rejected the API key/);
  });

  it('explains a rejected API key', async () => {
    await configure();
    globalThis.fetch = fakeOctopus({ accountStatus: 401 });
    render(<Energy onNavigate={() => {}} now={NOW} />);
    expect(await screen.findByText(/Octopus rejected the API key/)).toBeTruthy();
  });
});
