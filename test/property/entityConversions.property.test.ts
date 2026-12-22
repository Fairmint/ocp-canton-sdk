import fc from 'fast-check';

import type { Address, AddressType } from '../../src/types/native';
import { addressToDaml, damlAddressToNative } from '../../src/utils/typeConversions';

const countryCodeArb = fc.stringMatching(/^[A-Z]{2}$/);

const addressTypeArb = fc.constantFrom<AddressType>('LEGAL', 'CONTACT', 'OTHER');

const nonEmptyStringArb = fc.string({ minLength: 1, maxLength: 100 }).filter((s) => s.trim() !== '');

const optionalNonEmptyStringArb = fc.option(nonEmptyStringArb, { nil: undefined });

const addressArb = fc.record({
  address_type: addressTypeArb,
  country: countryCodeArb,
  street_suite: optionalNonEmptyStringArb,
  city: optionalNonEmptyStringArb,
  country_subdivision: optionalNonEmptyStringArb,
  postal_code: optionalNonEmptyStringArb,
}) as fc.Arbitrary<Address>;

describe('Property-based tests: Entity Conversions', () => {
  describe('address conversion properties', () => {
    test('address round-trip preserves required fields', () => {
      fc.assert(
        fc.property(addressArb, (address) => {
          const daml = addressToDaml(address);
          const native = damlAddressToNative(daml);

          expect(daml.country).toBe(address.country);
          expect(native.address_type).toBe(address.address_type);
          expect(native.country).toBe(address.country);
        }),
        { numRuns: 500 }
      );
    });

    test('address round-trip preserves non-empty optional fields', () => {
      fc.assert(
        fc.property(
          fc.record({
            address_type: addressTypeArb,
            country: countryCodeArb,
            street_suite: nonEmptyStringArb,
            city: nonEmptyStringArb,
            country_subdivision: nonEmptyStringArb,
            postal_code: nonEmptyStringArb,
          }) as fc.Arbitrary<Address>,
          (address) => {
            const daml = addressToDaml(address);
            const native = damlAddressToNative(daml);

            expect(native.street_suite).toBe(address.street_suite);
            expect(native.city).toBe(address.city);
            expect(native.country_subdivision).toBe(address.country_subdivision);
            expect(native.postal_code).toBe(address.postal_code);
          }
        ),
        { numRuns: 300 }
      );
    });

    test('empty optional fields are normalized', () => {
      fc.assert(
        fc.property(
          fc.record({
            address_type: addressTypeArb,
            country: countryCodeArb,
            street_suite: fc.constant(''),
            city: fc.constant(''),
            country_subdivision: fc.constant(''),
            postal_code: fc.constant(''),
          }) as fc.Arbitrary<Address>,
          (address) => {
            const daml = addressToDaml(address);

            expect(daml.street_suite).toBeNull();
            expect(daml.city).toBeNull();
            expect(daml.country_subdivision).toBeNull();
            expect(daml.postal_code).toBeNull();

            const native = damlAddressToNative(daml);
            expect(native.street_suite).toBeUndefined();
            expect(native.city).toBeUndefined();
            expect(native.country_subdivision).toBeUndefined();
            expect(native.postal_code).toBeUndefined();
          }
        ),
        { numRuns: 100 }
      );
    });

    test('DAML address types follow naming convention', () => {
      fc.assert(
        fc.property(addressArb, (address) => {
          const daml = addressToDaml(address);

          expect(daml.address_type).toMatch(/^OcfAddressType(Legal|Contact|Other)$/);
        }),
        { numRuns: 200 }
      );
    });
  });

  describe('address edge cases', () => {
    // `optionalString` only treats '' as empty, not whitespace.
    test('whitespace-only strings are preserved (current behavior)', () => {
      const address: Address = {
        address_type: 'LEGAL',
        country: 'US',
        street_suite: '   ',
      };

      const daml = addressToDaml(address);
      expect(daml.street_suite).toBe('   ');

      const native = damlAddressToNative(daml);
      expect(native.street_suite).toBe('   ');
    });

    test('long strings in optional fields are preserved', () => {
      fc.assert(
        fc.property(
          fc.record({
            address_type: addressTypeArb,
            country: countryCodeArb,
            street_suite: fc.string({ minLength: 100, maxLength: 500 }),
            city: fc.string({ minLength: 100, maxLength: 500 }),
          }) as fc.Arbitrary<Address>,
          (address) => {
            if (address.street_suite === '' || address.city === '') return;

            const daml = addressToDaml(address);
            const native = damlAddressToNative(daml);

            expect(native.street_suite).toBe(address.street_suite);
            expect(native.city).toBe(address.city);
          }
        ),
        { numRuns: 100 }
      );
    });
  });
});
