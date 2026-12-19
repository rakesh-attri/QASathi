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
      return `Query SQLite database ${step.connection} into {${step.outputVariable}}`;
    case 'data.readSqlite':
      return step.table
        ? `Read SQLite table ${step.table} from ${step.path} into {${step.outputVariable}}`
        : `Read SQLite file ${step.path} into {${step.outputVariable}}`;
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

    case 'ui.relatedListAction':
      return step.rowText
        ? `Click ${step.action} for "${step.rowText}" in the ${step.relatedList} related list`
        : `Click ${step.action} in the ${step.relatedList} related list`;
    case 'ui.relatedListAssertRow':
      return step.shouldExist === false
        ? `Check "${step.rowText}" is not in the ${step.relatedList} related list`
        : `Check "${step.rowText}" is in the ${step.relatedList} related list`;
    case 'ui.listViewSelect':
      return `Select the ${step.listView} list view`;
    case 'ui.listViewSearch':
      return `Search the list for ${step.searchText}`;
    case 'ui.tableRowClick':
      return `Click the table row "${step.rowText}"`;
    case 'ui.tableRowAssert':
      if (step.shouldExist === false) return `Check the table has no row "${step.rowText}"`;
      if (step.contains !== undefined) return `Check the table row "${step.rowText}" contains ${step.contains}`;
      if (step.expected !== undefined) return `Check the ${step.column ?? 'value'} in row "${step.rowText}" equals ${showValue(step.expected)}`;
      return `Check the table has a row "${step.rowText}"`;
    case 'ui.frameSwitch':
      return step.frame === 'main' ? 'Switch back to the main page' : `Switch to the ${step.frame} frame`;
    case 'ui.dragDrop':
      return `Drag ${step.sourceLabel} onto ${step.targetLabel}`;
    case 'ui.fileUpload':
      return `Upload file ${step.path} to the ${step.label ?? step.fieldLabel ?? (step.field ? humanizeFieldName(step.field) : 'file')} field`;
    case 'ui.datePicker':
      return `Set the ${fieldLabel(step)} date to ${showValue(step.value)}`;
    case 'ui.multiSelect':
      return `Select ${step.values.join(', ')} in the ${fieldLabel(step)} field`;
    case 'ui.setChecked':
      return `${step.checked ? 'Check' : 'Uncheck'} the ${step.label ?? step.fieldLabel ?? (step.field ? humanizeFieldName(step.field) : 'checkbox')}`;
    case 'ui.assertChecked':
      return `Check the ${step.label ?? step.fieldLabel ?? (step.field ? humanizeFieldName(step.field) : 'checkbox')} is ${step.checked ? 'checked' : 'unchecked'}`;
    case 'ui.selectRadio':
      return `Select the ${showValue(step.value)} option`;
    case 'ui.hover':
      return `Hover over ${step.label}`;
    case 'ui.keyboard':
      return `Press the ${step.key} key`;
    case 'ui.scrollTo':
      return `Scroll to ${step.label ?? step.fieldLabel ?? (step.field ? `the ${humanizeFieldName(step.field)} field` : 'the element')}`;
    case 'ui.waitForText':
      return `Wait for the text "${step.text}"`;
    case 'ui.waitForElement':
      return `Wait for ${step.label ?? step.fieldLabel ?? (step.field ? `the ${humanizeFieldName(step.field)} field` : 'the element')}`;
    case 'ui.assertVisible':
      return `Check ${step.label ?? step.fieldLabel ?? (step.field ? `the ${humanizeFieldName(step.field)} field` : 'the element')} is visible`;
    case 'ui.assertHidden':
      return `Check ${step.label ?? step.fieldLabel ?? (step.field ? `the ${humanizeFieldName(step.field)} field` : 'the element')} is hidden`;
    case 'ui.getText':
      return `Read ${step.label ?? step.fieldLabel ?? (step.field ? `the ${humanizeFieldName(step.field)} field` : 'the text')} into {${step.outputVariable}}`;
    case 'ui.doubleClick':
      return `Double-click ${step.label}`;
    case 'ui.rightClick':
      return `Right-click ${step.label}`;
    case 'ui.clearField':
      return `Clear the ${fieldLabel(step)} field`;
    case 'ui.typeText':
      return `Type ${showValue(step.value)} into the ${fieldLabel(step)} field`;
    case 'ui.selectTab':
      return `Open the ${step.label} tab`;
    case 'ui.assertText':
      return step.shouldExist === false
        ? `Check the text "${step.text}" is not shown`
        : `Check the text "${step.text}" is shown`;
    case 'ui.assertUrl':
      return `Check the page URL ${step.equals !== undefined ? `equals ${step.equals}` : `contains ${step.contains ?? ''}`}`;
    case 'ui.refreshPage':
      return 'Refresh the page';
    case 'ui.goBack':
      return 'Go back to the previous page';
    case 'api.upsert':
      return `Upsert Object: ${step.object} by ${step.externalIdField}`;
    case 'api.composite':
      return `Run ${step.requests.length} API requests together`;
    case 'api.toolingQuery':
      return 'Run Tooling API query';
    case 'api.metadataDeployCheck':
      return step.deployId ? `Check metadata deployment ${step.deployId}` : 'Check the latest metadata deployment';
    case 'api.search':
      return 'Search records (SOSL)';
    case 'api.describe':
      return `Describe Object: ${step.object}`;
    case 'api.limits':
      return 'Check org API limits';
    case 'api.cloneRecord':
      return `Clone Object: ${step.object} ${step.recordId}`;
    case 'salesforce.globalSearch':
      return `Search Salesforce for ${step.searchText}`;
    case 'salesforce.openApp':
      return `Open the ${step.appName} app`;
    case 'data.randomString':
      return `Generate a random string into {${step.variable}}`;
    case 'data.randomNumber':
      return `Generate a random number into {${step.variable}}`;
    case 'data.randomDate':
      return `Generate a random date into {${step.variable}}`;
    case 'data.transform':
      return `Transform ${showValue(step.value)} (${step.operation}) into {${step.variable}}`;
    case 'data.today':
      return `Set {${step.variable}} to today's date`;
    case 'data.uuid':
      return `Generate a unique id into {${step.variable}}`;
    case 'data.increment':
      return `Add ${step.by ?? 1} to {${step.variable}}`;
    case 'data.setVariableFromSoql':
      return `Set {${step.variable}} from SOQL field ${step.field}`;
    case 'data.joinList':
      return `Join {${step.sourceVariable}} into {${step.variable}}`;
    case 'data.splitText':
      return `Split ${showValue(step.value)} into {${step.variable}}`;
    case 'assert.contains':
      return `Check ${showValue(step.actual)} contains ${step.contains}`;
    case 'assert.notContains':
      return `Check ${showValue(step.actual)} does not contain ${step.contains}`;
    case 'assert.notEquals':
      return `Check ${showValue(step.actual)} does not equal ${showValue(step.notEquals)}`;
    case 'assert.greaterThan':
      return `Check ${showValue(step.actual)} is greater than ${showValue(step.expected)}`;
    case 'assert.lessThan':
      return `Check ${showValue(step.actual)} is less than ${showValue(step.expected)}`;
    case 'assert.matches':
      return `Check ${showValue(step.actual)} matches ${step.pattern}`;
    case 'assert.empty':
      return `Check ${showValue(step.actual)} is empty`;
    case 'assert.notEmpty':
      return `Check ${showValue(step.actual)} is not empty`;
    case 'utility.wait':
      return `Wait ${step.durationMs} ms`;
    case 'control.repeat':
      return `Repeat ${step.times} times`;
    case 'control.tryCatch':
      return 'Try steps, with recovery steps on failure';
    case 'api.httpCheck':
      return step.bodyContains
        ? `Check ${step.method ?? 'GET'} ${step.url} returns ${step.expectedStatus ?? 200} and contains "${step.bodyContains}"`
        : `Check ${step.method ?? 'GET'} ${step.url} returns ${step.expectedStatus ?? 200}`;
    case 'assert.emailReceived': {
      const criteria = [
        step.subjectContains ? `subject contains "${step.subjectContains}"` : '',
        step.fromContains ? `from contains "${step.fromContains}"` : '',
        step.toContains ? `to contains "${step.toContains}"` : '',
        step.bodyContains ? `body contains "${step.bodyContains}"` : '',
      ].filter(Boolean);
      return `Check an email was received (${criteria.join(', ')})`;
    }
    default: {
      const exhaustive: never = step;
      return String((exhaustive as Step).type);
    }
  }
}
