/**
 * Branded string types that stop semantically different identifiers from being mixed up.
 *
 * @example
 * ```typescript
 * const contractId = toContractId('00abc123');
 *
 * const wrongParty: PartyId = contractId; // Type error
 * console.log(contractId.length); // Still usable as a string
 * ```
 *
 * @module
 */

import { isNonEmptyString } from '../utils/typeGuards';

/** Exists only at compile time. */
declare const BRAND_SYMBOL: unique symbol;

type Brand<T, B extends string> = T & { readonly [BRAND_SYMBOL]: B };

/** Canton contract identifier: an opaque string assigned by the ledger on creation. */
export type ContractId = Brand<string, 'ContractId'>;

/** Canton party identifier, typically `hint::namespace` (e.g. `alice::12345`). */
export type PartyId = Brand<string, 'PartyId'>;

/** User-provided `id` of an OCF object. */
export type OcfId = Brand<string, 'OcfId'>;

/** Identifier that follows a security through its lifecycle (issuance, transfer, cancellation, etc.). */
export type SecurityId = Brand<string, 'SecurityId'>;

/**
 * All branded ID types share the same check: a non-empty string.
 *
 * @internal
 */
function createBrandedTypeGuard<T extends string>(): (value: unknown) => value is T {
  return (value: unknown): value is T => isNonEmptyString(value);
}

/** Whether `value` is a non-empty string. Does not check the ledger. */
export const isContractId = createBrandedTypeGuard<ContractId>();

/** Whether `value` is a non-empty string. Does not check the `hint::namespace` format or the ledger. */
export const isPartyId = createBrandedTypeGuard<PartyId>();

/** Whether `value` is a non-empty string. */
export const isOcfId = createBrandedTypeGuard<OcfId>();

/** Whether `value` is a non-empty string. */
export const isSecurityId = createBrandedTypeGuard<SecurityId>();

/** @throws Error if `value` is empty or not a string */
export function toContractId(value: string): ContractId {
  if (!isContractId(value)) {
    throw new Error(`Invalid ContractId: ${value}`);
  }
  return value;
}

/** @throws Error if `value` is empty or not a string */
export function toPartyId(value: string): PartyId {
  if (!isPartyId(value)) {
    throw new Error(`Invalid PartyId: ${value}`);
  }
  return value;
}

/** @throws Error if `value` is empty or not a string */
export function toOcfId(value: string): OcfId {
  if (!isOcfId(value)) {
    throw new Error(`Invalid OcfId: ${value}`);
  }
  return value;
}

/** @throws Error if `value` is empty or not a string */
export function toSecurityId(value: string): SecurityId {
  if (!isSecurityId(value)) {
    throw new Error(`Invalid SecurityId: ${value}`);
  }
  return value;
}

/** Cast to {@link ContractId} without validation. */
export function unsafeToContractId(value: string): ContractId {
  return value as ContractId;
}

/** Cast to {@link PartyId} without validation. */
export function unsafeToPartyId(value: string): PartyId {
  return value as PartyId;
}

/** Cast to {@link OcfId} without validation. */
export function unsafeToOcfId(value: string): OcfId {
  return value as OcfId;
}

/** Cast to {@link SecurityId} without validation. */
export function unsafeToSecurityId(value: string): SecurityId {
  return value as SecurityId;
}
