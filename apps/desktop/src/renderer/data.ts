export type StepStatus = 'passed' | 'pending' | 'running';

export interface Step {
  id: string;
  label: string;
  kind: 'screen' | 'action' | 'api' | 'assert';
  status: StepStatus;
  children?: Step[];
  detail?: {
    connection: string;
    object: string;
    field: string;
    interaction: string;
    value: string;
  };
}

export interface TreeNode {
  id: string;
  label: string;
  kind: 'folder' | 'test';
  children?: TreeNode[];
  badge?: string;
}

export const testTree: TreeNode[] = [
  {
    id: 'sales',
    label: 'Sales',
    kind: 'folder',
    children: [
      { id: 'lead-convert', label: 'Create and Convert Lead', kind: 'test', badge: '12' },
      { id: 'opp-stage', label: 'Opportunity Stage Path', kind: 'test', badge: '9' },
      { id: 'quote-approval', label: 'Quote Approval Flow', kind: 'test', badge: '14' },
    ],
  },
  {
    id: 'service',
    label: 'Service',
    kind: 'folder',
    children: [
      { id: 'case-escalation', label: 'Case Escalation Rules', kind: 'test', badge: '7' },
      { id: 'knowledge', label: 'Knowledge Article Publish', kind: 'test', badge: '6' },
    ],
  },
  {
    id: 'api',
    label: 'API and Data',
    kind: 'folder',
    children: [
      { id: 'seed-accounts', label: 'Seed Test Accounts', kind: 'test', badge: '4' },
      { id: 'cleanup', label: 'Cleanup Test Data', kind: 'test', badge: '3' },
    ],
  },
];

const d = (field: string, value: string, interaction = 'Set') => ({
  connection: 'DemoEnv (Sandbox)',
  object: 'Lead',
  field,
  interaction,
  value,
});

export const initialSteps: Step[] = [
  {
    id: 'connect',
    label: 'Salesforce Connect: DemoEnv (Sandbox)',
    kind: 'action',
    status: 'passed',
    detail: { connection: 'DemoEnv (Sandbox)', object: '—', field: '—', interaction: 'Connect', value: 'Sales (Lightning)' },
  },
  {
    id: 'lead-new',
    label: 'On Lead New screen',
    kind: 'screen',
    status: 'passed',
    children: [
      { id: 'status', label: 'Set the Lead Status field to New', kind: 'action', status: 'passed', detail: d('Status', 'New') },
      { id: 'lastname', label: 'Set the Last Name field to Sharma', kind: 'action', status: 'passed', detail: d('LastName', 'Sharma') },
      { id: 'company', label: 'Set the Company field to Acme', kind: 'action', status: 'passed', detail: d('Company', 'Acme') },
      { id: 'email', label: 'Set the Email field to lead@acme.example', kind: 'action', status: 'passed', detail: d('Email', 'lead@acme.example') },
      { id: 'save', label: 'Click the Save button', kind: 'action', status: 'passed', detail: d('Save', '', 'Click') },
    ],
  },
  {
    id: 'lead-detail',
    label: 'On Lead Record Detail screen',
    kind: 'screen',
    status: 'passed',
    children: [
      {
        id: 'assert-quality',
        label: 'Assert the Data Quality field equals 3',
        kind: 'assert',
        status: 'passed',
        detail: d('Data_Quality__c', '3', 'Read / Assert'),
      },
      { id: 'convert', label: 'Click the Convert button', kind: 'action', status: 'passed', detail: d('Convert', '', 'Click') },
    ],
  },
  {
    id: 'lead-convert-screen',
    label: 'On Lead Convert screen',
    kind: 'screen',
    status: 'pending',
    children: [
      { id: 'convert-confirm', label: 'Click the Convert button', kind: 'action', status: 'pending', detail: d('Convert', '', 'Click') },
      {
        id: 'assert-account',
        label: 'Assert an Account named Acme was created',
        kind: 'assert',
        status: 'pending',
        detail: { connection: 'DemoEnv (Sandbox)', object: 'Account', field: 'Name', interaction: 'Read / Assert', value: 'Acme' },
      },
    ],
  },
  {
    id: 'api-verify',
    label: 'SOQL Query: verify Lead is converted',
    kind: 'api',
    status: 'pending',
    detail: {
      connection: 'DemoEnv (Sandbox)',
      object: 'Lead',
      field: 'IsConverted',
      interaction: 'SOQL Query',
      value: "SELECT IsConverted FROM Lead WHERE Id = '{LeadId}'",
    },
  },
];
