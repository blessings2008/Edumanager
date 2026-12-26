/**
 * Keep the historical Finance import path stable while routing every school
 * finance surface through the invoice-free student account workflow.
 * The legacy invoice composer is intentionally no longer reachable here.
 */
export { default } from "./FinanceAccounts";
