/**
 * energyData.js — gathers what the Energy tab needs from the database: the
 * Octopus credentials, gas units, and the linked Direct Debit bill. The bill
 * is read RAW from Dexie (integer pence), not through the pounds-at-the-edge
 * repository, because it goes straight into the pence engine.
 */

import { db } from './schema.js';
import { settings } from './settings.js';

/**
 * @returns {Promise<{ configured: boolean, accountNumber: string|null,
 *   apiKey: string|null, gasUnits: 'm3'|'kWh', ddBill: object|null }>}
 */
export async function gatherEnergyConfig() {
  const [accountNumber, apiKey, gasUnits, billId] = await Promise.all([
    settings.getOctopusAccountNumber(),
    settings.getOctopusApiKey(),
    settings.getEnergyGasUnits(),
    settings.getEnergyDirectDebitBillId(),
  ]);
  const ddBill = billId == null ? null : (await db.recurringBills.get(billId)) ?? null;
  return { configured: Boolean(accountNumber && apiKey), accountNumber, apiKey, gasUnits, ddBill };
}
