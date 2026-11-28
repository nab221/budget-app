/**
 * Energy section of Settings: fields persist through the real settings table,
 * and Test connection reports the tariffs and the balance (as interpreted, so
 * the owner can check the sign against the Octopus app).
 */
import { resetDb } from '../../db/test-utils.js';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { settings } from '../../db/settings.js';
import { recurringBillsRepo, categoriesRepo } from '../../db/repositories.js';
import EnergySettings from './EnergySettings.jsx';

const json = (body, status = 200) => ({ ok: status < 300, status, json: async () => body });
const ACCOUNT = {
  properties: [{
    moved_in_at: '2022-01-01T00:00:00Z',
    moved_out_at: null,
    electricity_meter_points: [{ mpan: 'M', is_export: false, meters: [{ serial_number: 'E' }], agreements: [
      { tariff_code: 'E-1R-INTELLI-VAR-22-10-14-C', valid_from: '2024-01-01T00:00:00Z', valid_to: '2025-01-01T00:00:00Z' },
      { tariff_code: 'E-1R-VAR-22-11-01-C', valid_from: '2025-01-01T00:00:00Z', valid_to: null },
    ] }],
    gas_meter_points: [{ mprn: 'G', meters: [{ serial_number: 'GS' }], agreements: [
      { tariff_code: 'G-1R-VAR-22-11-01-C', valid_from: '2025-01-01T00:00:00Z', valid_to: null },
    ] }],
  }],
};

function stubOctopus({ accountStatus = 200, balance = 4800 } = {}) {
  globalThis.fetch = vi.fn(async (url, init) => {
    if (url.includes('/accounts/')) return json(accountStatus === 200 ? ACCOUNT : {}, accountStatus);
    if (init?.body?.includes('obtainKrakenToken')) return json({ data: { obtainKrakenToken: { token: 't' } } });
    if (init?.body?.includes('balance')) return json({ data: { account: { balance } } });
    throw new Error(`unrouted ${url}`);
  });
}

const realFetch = globalThis.fetch;
beforeEach(resetDb);
afterEach(() => { cleanup(); globalThis.fetch = realFetch; });

describe('EnergySettings', () => {
  it('saves the account number on blur, normalised', async () => {
    render(<EnergySettings />);
    const input = await screen.findByLabelText('Octopus account number');
    fireEvent.change(input, { target: { value: ' a-1234abcd ' } });
    fireEvent.blur(input);
    await vi.waitFor(async () => expect(await settings.getOctopusAccountNumber()).toBe('A-1234ABCD'));
  });

  it('stays mounted while a save re-reads settings (a click straight after typing still lands)', async () => {
    render(<EnergySettings />);
    const button = await screen.findByRole('button', { name: 'Test connection' });
    const input = screen.getByLabelText('API key');
    fireEvent.change(input, { target: { value: 'sk_test_key' } });
    fireEvent.blur(input);
    await vi.waitFor(async () => expect(await settings.getOctopusApiKey()).toBe('sk_test_key'));
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.getByRole('button', { name: 'Test connection' })).toBe(button);
  });

  it('warns that the key is included in backups', async () => {
    render(<EnergySettings />);
    expect(await screen.findByText(/included in JSON backups/)).toBeTruthy();
  });

  it('lists active bills to link as the Direct Debit and saves the choice', async () => {
    const categoryId = await categoriesRepo.add({ name: 'Utilities', kind: 'spending' });
    const id = await recurringBillsRepo.add({ label: 'Octopus DD', amountPence: 120, categoryId, frequency: 'monthly', nextDueDate: '2026-12-01' });
    render(<EnergySettings />);
    const select = await screen.findByLabelText('Direct Debit expense');
    expect(await screen.findByRole('option', { name: /Octopus DD/ })).toBeTruthy();
    fireEvent.change(select, { target: { value: String(id) } });
    await vi.waitFor(async () => expect(await settings.getEnergyDirectDebitBillId()).toBe(id));
  });

  it('Test connection shows the current tariffs and the balance as credit', async () => {
    await settings.setOctopusAccountNumber('A-1234ABCD');
    await settings.setOctopusApiKey('sk_test_key');
    stubOctopus({ balance: 4800 });
    render(<EnergySettings />);
    fireEvent.click(await screen.findByRole('button', { name: 'Test connection' }));
    expect(await screen.findByText('Electricity: VAR-22-11-01 · Gas: VAR-22-11-01')).toBeTruthy();
    expect((await screen.findByText(/in credit/)).textContent).toMatch(/Balance: £48\.00 in credit/);
  });

  it('Test connection explains a rejected key', async () => {
    await settings.setOctopusAccountNumber('A-1234ABCD');
    await settings.setOctopusApiKey('sk_bad');
    stubOctopus({ accountStatus: 401 });
    render(<EnergySettings />);
    fireEvent.click(await screen.findByRole('button', { name: 'Test connection' }));
    expect(await screen.findByText(/Octopus rejected the API key/)).toBeTruthy();
  });
});
