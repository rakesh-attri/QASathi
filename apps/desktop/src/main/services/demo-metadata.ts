import type { FieldDescribe, ObjectDescribe } from '@orgsaathi/salesforce';

/**
 * Realistic demo metadata for ORGSAATHI_DEMO_METADATA=1, so the Org
 * Explorer and capture resolution can be shown without a live org.
 * Labels mirror a real org: the Lead Status field label in describe is
 * bare ("Status") while the Lightning UI shows "Lead Status".
 */

function field(partial: Partial<FieldDescribe> & Pick<FieldDescribe, 'name' | 'label' | 'type'>): FieldDescribe {
  return { createable: true, updateable: true, nillable: true, ...partial };
}

function picklist(name: string, label: string, values: string[]): FieldDescribe {
  return field({
    name,
    label,
    type: 'picklist',
    picklistValues: values.map((value) => ({ label: value, value, active: true })),
  });
}

export const demoMetadataObjects: ObjectDescribe[] = [
  {
    name: 'Lead',
    label: 'Lead',
    labelPlural: 'Leads',
    custom: false,
    createable: true,
    updateable: true,
    queryable: true,
    fields: [
      field({ name: 'Id', label: 'Lead ID', type: 'id', createable: false, updateable: false, nillable: false }),
      field({ name: 'FirstName', label: 'First Name', type: 'string' }),
      field({ name: 'LastName', label: 'Last Name', type: 'string', nillable: false }),
      field({ name: 'Company', label: 'Company', type: 'string', nillable: false }),
      field({ name: 'Email', label: 'Email', type: 'email' }),
      field({ name: 'Phone', label: 'Phone', type: 'phone' }),
      picklist('Status', 'Status', ['New', 'Working - Contacted', 'Nurturing', 'Qualified', 'Unqualified']),
      picklist('LeadSource', 'Lead Source', ['Web', 'Phone Inquiry', 'Partner Referral', 'Purchased List', 'Other']),
      picklist('Industry', 'Industry', ['Agriculture', 'Banking', 'Education', 'Healthcare', 'Technology']),
      field({ name: 'AnnualRevenue', label: 'Annual Revenue', type: 'currency' }),
      field({ name: 'NumberOfEmployees', label: 'No. of Employees', type: 'int' }),
      field({ name: 'IsConverted', label: 'Converted', type: 'boolean', createable: false, updateable: false }),
      field({ name: 'OwnerId', label: 'Owner ID', type: 'reference', referenceTo: ['User', 'Group'] }),
      field({ name: 'CreatedDate', label: 'Created Date', type: 'datetime', createable: false, updateable: false }),
    ],
  },
  {
    name: 'Account',
    label: 'Account',
    labelPlural: 'Accounts',
    custom: false,
    createable: true,
    updateable: true,
    queryable: true,
    fields: [
      field({ name: 'Id', label: 'Account ID', type: 'id', createable: false, updateable: false, nillable: false }),
      field({ name: 'Name', label: 'Account Name', type: 'string', nillable: false }),
      picklist('Type', 'Type', ['Prospect', 'Customer - Direct', 'Customer - Channel', 'Partner', 'Other']),
      picklist('Industry', 'Industry', ['Agriculture', 'Banking', 'Education', 'Healthcare', 'Technology']),
      field({ name: 'Phone', label: 'Account Phone', type: 'phone' }),
      field({ name: 'Website', label: 'Website', type: 'url' }),
      field({ name: 'AnnualRevenue', label: 'Annual Revenue', type: 'currency' }),
      field({ name: 'NumberOfEmployees', label: 'Employees', type: 'int' }),
      field({ name: 'BillingCity', label: 'Billing City', type: 'string' }),
      field({ name: 'BillingCountry', label: 'Billing Country', type: 'string' }),
      field({ name: 'OwnerId', label: 'Owner ID', type: 'reference', referenceTo: ['User', 'Group'] }),
    ],
  },
  {
    name: 'Opportunity',
    label: 'Opportunity',
    labelPlural: 'Opportunities',
    custom: false,
    createable: true,
    updateable: true,
    queryable: true,
    fields: [
      field({ name: 'Id', label: 'Opportunity ID', type: 'id', createable: false, updateable: false, nillable: false }),
      field({ name: 'Name', label: 'Opportunity Name', type: 'string', nillable: false }),
      field({ name: 'AccountId', label: 'Account ID', type: 'reference', referenceTo: ['Account'] }),
      picklist('StageName', 'Stage', ['Prospecting', 'Qualification', 'Needs Analysis', 'Proposal/Price Quote', 'Negotiation/Review', 'Closed Won', 'Closed Lost']),
      field({ name: 'Amount', label: 'Amount', type: 'currency' }),
      field({ name: 'CloseDate', label: 'Close Date', type: 'date', nillable: false }),
      field({ name: 'Probability', label: 'Probability (%)', type: 'percent' }),
      picklist('Type', 'Type', ['Existing Business', 'New Business']),
      picklist('LeadSource', 'Lead Source', ['Web', 'Phone Inquiry', 'Partner Referral', 'Other']),
      field({ name: 'OwnerId', label: 'Owner ID', type: 'reference', referenceTo: ['User', 'Group'] }),
    ],
  },
  {
    name: 'Contact',
    label: 'Contact',
    labelPlural: 'Contacts',
    custom: false,
    createable: true,
    updateable: true,
    queryable: true,
    fields: [
      field({ name: 'Id', label: 'Contact ID', type: 'id', createable: false, updateable: false, nillable: false }),
      field({ name: 'FirstName', label: 'First Name', type: 'string' }),
      field({ name: 'LastName', label: 'Last Name', type: 'string', nillable: false }),
      field({ name: 'AccountId', label: 'Account ID', type: 'reference', referenceTo: ['Account'] }),
      field({ name: 'Email', label: 'Email', type: 'email' }),
      field({ name: 'Phone', label: 'Business Phone', type: 'phone' }),
      field({ name: 'Title', label: 'Title', type: 'string' }),
      picklist('LeadSource', 'Lead Source', ['Web', 'Phone Inquiry', 'Partner Referral', 'Other']),
    ],
  },
  {
    name: 'Case',
    label: 'Case',
    labelPlural: 'Cases',
    custom: false,
    createable: true,
    updateable: true,
    queryable: true,
    fields: [
      field({ name: 'Id', label: 'Case ID', type: 'id', createable: false, updateable: false, nillable: false }),
      field({ name: 'CaseNumber', label: 'Case Number', type: 'string', createable: false, updateable: false }),
      field({ name: 'Subject', label: 'Subject', type: 'string' }),
      picklist('Status', 'Status', ['New', 'Working', 'Escalated', 'Closed']),
      picklist('Origin', 'Case Origin', ['Phone', 'Email', 'Web']),
      picklist('Priority', 'Priority', ['High', 'Medium', 'Low']),
      field({ name: 'AccountId', label: 'Account ID', type: 'reference', referenceTo: ['Account'] }),
      field({ name: 'ContactId', label: 'Contact ID', type: 'reference', referenceTo: ['Contact'] }),
    ],
  },
  {
    name: 'Project__c',
    label: 'Project',
    labelPlural: 'Projects',
    custom: true,
    createable: true,
    updateable: true,
    queryable: true,
    fields: [
      field({ name: 'Id', label: 'Project ID', type: 'id', createable: false, updateable: false, nillable: false }),
      field({ name: 'Name', label: 'Project Name', type: 'string', nillable: false }),
      picklist('Status__c', 'Status', ['Planned', 'In Progress', 'On Hold', 'Completed']),
      field({ name: 'Start_Date__c', label: 'Start Date', type: 'date' }),
      field({ name: 'Budget__c', label: 'Budget', type: 'currency' }),
      field({ name: 'Account__c', label: 'Account', type: 'reference', referenceTo: ['Account'] }),
    ],
  },
];
