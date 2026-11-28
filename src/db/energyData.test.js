import { resetDb } from './test-utils.js';
import { describe, it, expect, beforeEach } from 'vitest';
import { settings } from './settings.js';
import { recurringBillsRepo, categoriesRepo } from './repositories.js';
import { gatherEnergyConfig } from './energyData.js';

beforeEach(resetDb);

async function addBill(amountPounds) {
  const categoryId = await categoriesRepo.add({ name: 'Utilities', kind: 'spending' });
  return recurringBillsRepo.add({
    label: 'Octopus', amountPence: amountPounds, categoryId, frequency: 'monthly', nextDueDate: '2026-12-01',
  });
}

describe('gatherEnergyConfig', () => {
  it('is not configured until both account number and key are set', async () => {
    expect((await gatherEnergyConfig()).configured).toBe(false);
    await settings.setOctopusAccountNumber('A-1234ABCD');
    expect((await gatherEnergyConfig()).configured).toBe(false);
    await settings.setOctopusApiKey('sk_test_key');
    expect(await gatherEnergyConfig()).toMatchObject({
      configured: true, accountNumber: 'A-1234ABCD', apiKey: 'sk_test_key', gasUnits: 'm3', ddBill: null,
    });
  });

  it('returns the linked bill raw, in pence', async () => {
    const id = await addBill(120);
    await settings.setEnergyDirectDebitBillId(id);
    expect((await gatherEnergyConfig()).ddBill).toMatchObject({ id, amountPence: 12000, frequency: 'monthly' });
  });

  it('returns no bill once the linked bill is deleted', async () => {
    const id = await addBill(120);
    await settings.setEnergyDirectDebitBillId(id);
    await recurringBillsRepo.delete(id);
    expect((await gatherEnergyConfig()).ddBill).toBeNull();
  });
});
