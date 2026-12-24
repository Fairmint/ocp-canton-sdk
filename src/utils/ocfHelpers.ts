import {
  getAllOcfTypes,
  getOcfMetadata,
  isValidOcfType,
  OCF_METADATA,
  type OcfMetadataObjectType,
} from './ocfMetadata';

/** Create-argument field that holds the OCF data for a type, e.g. `stakeholder_data`. */
export function getOcfDataFieldName(type: OcfMetadataObjectType): string {
  const metadata = getOcfMetadata(type);
  return metadata.ocfIdPath[0];
}

export function extractOcfIdFromCreateArgs(type: OcfMetadataObjectType, createArgs: unknown): string | undefined {
  if (!createArgs || typeof createArgs !== 'object') {
    return undefined;
  }

  const metadata = getOcfMetadata(type);
  let current: unknown = createArgs;

  for (const key of metadata.ocfIdPath) {
    if (current === null || current === undefined || typeof current !== 'object') {
      return undefined;
    }
    current = (current as Record<string, unknown>)[key];
  }

  return typeof current === 'string' ? current : undefined;
}

/** Pluralized display label including the count, e.g. `5 Stakeholders`. */
export function getOcfTypeLabel(type: OcfMetadataObjectType, count: number): string {
  const labelMap: Partial<Record<OcfMetadataObjectType, { singular: string; plural: string }>> = {
    STOCK_CLASS: { singular: 'Stock Class', plural: 'Stock Classes' },
    STAKEHOLDER: { singular: 'Stakeholder', plural: 'Stakeholders' },
    STOCK_PLAN: { singular: 'Stock Plan', plural: 'Stock Plans' },
    STOCK_LEGEND_TEMPLATE: { singular: 'Stock Legend Template', plural: 'Stock Legend Templates' },
    DOCUMENT: { singular: 'Document', plural: 'Documents' },
    VESTING_TERMS: { singular: 'Vesting Terms', plural: 'Vesting Terms' },
    TX_STOCK_ISSUANCE: { singular: 'Stock Issuance', plural: 'Stock Issuances' },
    TX_WARRANT_ISSUANCE: { singular: 'Warrant Issuance', plural: 'Warrant Issuances' },
    TX_CONVERTIBLE_ISSUANCE: { singular: 'Convertible Issuance', plural: 'Convertible Issuances' },
    TX_STOCK_PLAN_POOL_ADJUSTMENT: { singular: 'Stock Plan Pool Adjustment', plural: 'Stock Plan Pool Adjustments' },
    TX_STOCK_CLASS_AUTHORIZED_SHARES_ADJUSTMENT: {
      singular: 'Stock Class Authorized Shares Adjustment',
      plural: 'Stock Class Authorized Shares Adjustments',
    },
    TX_STOCK_CANCELLATION: { singular: 'Stock Cancellation', plural: 'Stock Cancellations' },
    TX_WARRANT_CANCELLATION: { singular: 'Warrant Cancellation', plural: 'Warrant Cancellations' },
    TX_CONVERTIBLE_CANCELLATION: { singular: 'Convertible Cancellation', plural: 'Convertible Cancellations' },
    TX_EQUITY_COMPENSATION_CANCELLATION: {
      singular: 'Equity Compensation Cancellation',
      plural: 'Equity Compensation Cancellations',
    },
    TX_ISSUER_AUTHORIZED_SHARES_ADJUSTMENT: {
      singular: 'Issuer Authorized Shares Adjustment',
      plural: 'Issuer Authorized Shares Adjustments',
    },
    TX_EQUITY_COMPENSATION_ISSUANCE: {
      singular: 'Equity Compensation Issuance',
      plural: 'Equity Compensation Issuances',
    },
    TX_EQUITY_COMPENSATION_EXERCISE: {
      singular: 'Equity Compensation Exercise',
      plural: 'Equity Compensation Exercises',
    },
  };

  const labels = labelMap[type];
  if (labels) {
    const label = count === 1 ? labels.singular : labels.plural;
    return `${count} ${label}`;
  }

  const fallback = type
    .replace(/^TX_/, '')
    .split('_')
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
    .join(' ');

  return `${count} ${fallback}${count === 1 ? '' : 's'}`;
}

export { getAllOcfTypes, getOcfMetadata, isValidOcfType, OCF_METADATA, type OcfMetadataObjectType };
