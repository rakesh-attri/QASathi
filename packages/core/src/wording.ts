import type { ScalarValue, Step } from './types.js';

/**
 * Turn a field API name into a readable label:
 * `LastName` -> "Last Name", `Lead_Status__c` -> "Lead Status".
 */
export function humanizeFieldName(field: string): string {
  return field
    .replace(/__c$/i, '')
    .replace(/_/g, ' ')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim();
}

function fieldLabel(step: { field: string; fieldLabel?: string }): string {
  return step.fieldLabel ?? humanizeFieldName(step.field);
}

function showValue(value: ScalarValue | undefined): string {
  if (value === undefined) return '';
  if (value === null) return 'blank';
  if (typeof value === 'boolean') return value ? 'checked' : 'unchecked';
  return String(value);
}

/**
 * Plain-English checklist text for one step, as shown in Studio.
 * A step's explicit `name` always wins over the generated wording.
 */
export function stepWording(step: Step): string {
  if (step.name) return step.name;

  switch (step.type) {
    case 'salesforce.connect':
      return `Connect to Salesforce: ${step.connection}`;
    case 'salesforce.navigate':
      if (step.object && step.recordId) return `Open ${step.object} record ${step.recordId}`;
      if (step.object) return `Open the ${step.object} list`;
      return `Open ${step.url ?? 'page'}`;
    case 'salesforce.convertLead':
      return `Convert Lead ${step.leadId}`;
    case 'salesforce.apex':
      return `Run Apex ${step.className}${step.method ? `.${step.method}` : ''}`;
    case 'ui.screen':
      return `On ${step.object} ${step.screen} screen`;
    case 'ui.setField':
      return `Set the ${fieldLabel(step)} field to ${showValue(step.value)}`;
    case 'ui.click':
      return `Click the ${step.label} button`;
    case 'ui.select':
      return `Select ${showValue(step.value)} in the ${fieldLabel(step)} field`;
    case 'ui.lookup':
      return `Set the ${fieldLabel(step)} lookup to ${showValue(step.value)}`;
    case 'ui.readAssert':
      if (step.contains !== undefined) {
        return `Check the ${fieldLabel(step)} field contains ${step.contains}`;
      }
      return step.expected !== undefined
        ? `Check the ${fieldLabel(step)} field equals ${showValue(step.expected)}`
        : `Read the ${fieldLabel(step)} field`;
    case 'ui.waitFor':
      return `Wait for ${step.label ?? (step.field ? `the ${humanizeFieldName(step.field)} field` : 'the page')}`;
    case 'ui.screenshot':
      return step.screenshotName
        ? `Take a screenshot: ${step.screenshotName}`
        : 'Take a screenshot';
    case 'api.create': {
      const variable = step.output?.id;
      return variable
        ? `Create Object: ${step.object} => ${variable}`
        : `Create Object: ${step.object}`;
    }
    case 'api.read':
      return `Read Object: ${step.object} ${step.recordId}`;
    case 'api.update':
      return `Update Object: ${step.object} ${step.recordId}`;
    case 'api.delete':
      return `Delete Object: ${step.object} ${step.recordId}`;
    case 'api.soql':
      return step.assert && step.assert.length > 0
        ? `Run SOQL query and check ${step.assert.map((a) => a.field).join(', ')}`
        : 'Run SOQL query';
    case 'control.if':
      return `If ${step.condition}`;
    case 'control.forEach':
      return `For each {${step.itemVariable}} in ${step.items}`;
    case 'control.while':
      return `While ${step.condition}`;
    case 'control.switch':
      return `Switch on ${step.expression}`;
    case 'control.break':
      return 'Break out of the loop';
    case 'control.group':
      return step.groupName;
    case 'control.finally':
      return 'Finally (always runs)';
    case 'data.setVariable':
      return `Set {${step.variable}} to ${showValue(step.value)}`;
    case 'data.readCsv':
      return `Read CSV file ${step.path} into {${step.outputVariable}}`;
    case 'data.readExcel':
      return `Read Excel file ${step.path} into {${step.outputVariable}}`;
    case 'data.readJson':
      return `Read JSON file ${step.path} into {${step.outputVariable}}`;
    case 'data.databaseQuery':
      return `Query database ${step.connection} into {${step.outputVariable}}`;
    case 'assert.value':
      return step.equals !== undefined
        ? `Check ${showValue(step.actual)} equals ${showValue(step.equals)}`
        : `Check ${showValue(step.actual)} contains ${step.contains ?? ''}`;
    case 'assert.label':
      return `Check the ${humanizeFieldName(step.field)} label is ${step.expectedLabel}`;
    case 'assert.message':
      return `Check the message "${step.expectedMessage}" is shown`;
    case 'assert.count':
      return `Check {${step.variable}} has ${step.equals} items`;
    case 'assert.apiResult':
      return `Check API result: ${step.assert.map((a) => a.field).join(', ')}`;
    case 'utility.comment':
      return step.text;
    case 'utility.fail':
      return `Fail the test: ${step.message}`;
    case 'utility.log':
      return `Log: ${step.message}`;
    case 'test.call':
      return `Call test ${step.test}`;
    case 'utility.customJs':
      return 'Run custom JavaScript step';
    default: {
      const exhaustive: never = step;
      return String((exhaustive as Step).type);
    }
  }
}
