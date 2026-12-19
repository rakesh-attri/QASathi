/**
 * Salesforce Lightning apps a test can open in the Step Builder.
 * Curated standard apps plus a custom app developer name (for example
 * a custom Lightning app's API name, like `My_Console` or
 * `namespace__My_App`). The stored value is the app developer name;
 * empty means the org home page.
 */
export interface SalesforceAppOption {
  value: string;
  label: string;
}

export const SALESFORCE_APPS: SalesforceAppOption[] = [
  { value: '', label: 'Org home (no specific app)' },
  { value: 'standard__Sales', label: 'Sales' },
  { value: 'standard__Service', label: 'Service' },
  { value: 'standard__Marketing', label: 'Marketing' },
];

export const CUSTOM_APP_VALUE = '__custom__';

const APP_NAME = /^[A-Za-z][A-Za-z0-9_]*(__[A-Za-z][A-Za-z0-9_]*)?$/;

/** Meaningful validation for a stored/custom app value. */
export function validateSalesforceApp(app: string): string | null {
  const value = app.trim();
  if (!value) return null;
  if (SALESFORCE_APPS.some((option) => option.value === value)) return null;
  if (!APP_NAME.test(value)) {
    return (
      'Salesforce app must be an app developer name using letters, ' +
      'numbers and underscores (for example My_Console), with no spaces.'
    );
  }
  return null;
}

/** Lightning path the Step Builder opens for a test's app. */
export function salesforceAppTargetPath(app: string | undefined): string {
  const value = (app ?? '').trim();
  if (!value || validateSalesforceApp(value)) return '/lightning/page/home';
  return `/lightning/app/${value}`;
}

export function salesforceAppLabel(app: string | undefined): string {
  const value = (app ?? '').trim();
  if (!value) return 'Org home';
  return SALESFORCE_APPS.find((option) => option.value === value)?.label ?? value;
}
