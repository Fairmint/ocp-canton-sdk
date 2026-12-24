import { countManifestObjects, type OcfManifest } from '../../src/utils/cantonOcfExtractor';

describe('countManifestObjects', () => {
  const fullManifest: OcfManifest = {
    issuer: { id: 'issuer-1', object_type: 'ISSUER' },
    stakeholders: [{ id: 's1' }, { id: 's2' }] as OcfManifest['stakeholders'],
    stockClasses: [{ id: 'sc1' }] as OcfManifest['stockClasses'],
    stockPlans: [] as OcfManifest['stockPlans'],
    vestingTerms: [{ id: 'vt1' }] as OcfManifest['vestingTerms'],
    transactions: [{ id: 't1' }, { id: 't2' }, { id: 't3' }] as OcfManifest['transactions'],
    valuations: [{ id: 'v1' }] as OcfManifest['valuations'],
    documents: [{ id: 'd1' }, { id: 'd2' }] as OcfManifest['documents'],
    financings: [{ id: 'f1' }] as OcfManifest['financings'],
    stockLegendTemplates: [] as OcfManifest['stockLegendTemplates'],
  };

  test('counts all objects in a full manifest', () => {
    expect(countManifestObjects(fullManifest)).toBe(12);
  });

  test('handles partial manifest missing valuations, documents, and stockLegendTemplates', () => {
    // Simulates buildCaptableInput output which omits these fields
    const partial: Partial<OcfManifest> = {
      issuer: fullManifest.issuer,
      stakeholders: fullManifest.stakeholders,
      stockClasses: fullManifest.stockClasses,
      stockPlans: fullManifest.stockPlans,
      vestingTerms: fullManifest.vestingTerms,
      transactions: fullManifest.transactions,
    };

    expect(countManifestObjects(partial)).toBe(8);
  });

  test('handles empty manifest', () => {
    expect(countManifestObjects({})).toBe(0);
  });

  test('handles manifest with only issuer', () => {
    expect(countManifestObjects({ issuer: fullManifest.issuer })).toBe(1);
  });

  test('handles manifest with null issuer', () => {
    expect(countManifestObjects({ issuer: null })).toBe(0);
  });
});
