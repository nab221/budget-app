/**
 * If the Energy settings can't be read from the database, the tab says so
 * (instead of sitting on "Loading…") and Retry reads them again.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';

const gather = vi.fn();
vi.mock('../../db/energyData.js', () => ({ gatherEnergyConfig: (...a) => gather(...a) }));

const { default: Energy } = await import('../Energy.jsx');

afterEach(cleanup);

describe('Energy tab — settings read failure', () => {
  it('shows an error and retries the settings read', async () => {
    gather.mockRejectedValueOnce(new Error('IndexedDB unavailable'));
    gather.mockResolvedValue({ configured: false, accountNumber: null, apiKey: null, gasUnits: 'm3', ddBill: null });
    render(<Energy onNavigate={() => {}} now={new Date('2026-11-28T10:00:00Z')} />);
    expect((await screen.findByRole('alert')).textContent).toMatch(/Couldn't read your Energy settings/);
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Connect your Octopus account')).toBeTruthy();
  });
});
