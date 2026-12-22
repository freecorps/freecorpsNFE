/**
 * The company field of the fiscal screens (`CompanyContext`) is a combobox, not a native select:
 * the journeys open it and pick the option by the company id (`data-value`), and read the choice
 * from the same attribute of the field. `chooseCompany` finds only a company of the loaded page of
 * the list (the first 20); one further down is reached by the search or by the URL (`?company=`).
 */
export async function chooseCompany(page, label, companyId) {
  await page.getByLabel(label, { exact: true }).click();
  await page.locator(`[role="option"][data-value="${companyId}"]`).click();
}
export function chosenCompany(page, label) {
  return page.getByLabel(label, { exact: true }).getAttribute("data-value");
}
