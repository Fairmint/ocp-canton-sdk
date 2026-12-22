import { type DisclosedContract, type LedgerJsonApiClient, type ValidatorApiClient } from '@fairmint/canton-node-sdk';
import { Fairmint } from '@fairmint/open-captable-protocol-daml-js';
import * as fs from 'fs';

import { resolveOpenCapTableDarForOcpSdkRepo } from '../../../scripts/lib/resolveOpenCapTableDarForOcpSdkRepo';
import { requireFirst } from '../../../src/utils/requireDefined';

export interface DeploymentResult {
  ocpFactoryContractId: string;
  ocpFactoryTemplateId: string;
  packageIds: string[];
}

/** Querying for OcpFactory contracts succeeds, even with no results, only when the packages are uploaded. */
async function arePackagesDeployed(client: LedgerJsonApiClient): Promise<boolean> {
  try {
    await client.getActiveContracts({
      templateIds: [Fairmint.OpenCapTable.OcpFactory.OcpFactory.templateId],
    });
    return true;
  } catch {
    return false;
  }
}

async function deployContracts(client: LedgerJsonApiClient): Promise<string[]> {
  const darPath = resolveOpenCapTableDarForOcpSdkRepo();

  console.log(`Uploading DAR file: ${darPath}`);

  await client.uploadDar({ darFile: fs.readFileSync(darPath) });

  const { packageIds } = await client.listPackages();
  console.log(`Packages on ledger after upload: ${packageIds.length}`);

  return packageIds;
}

async function findExistingFactory(client: LedgerJsonApiClient, systemOperatorParty: string): Promise<string | null> {
  const { templateId } = Fairmint.OpenCapTable.OcpFactory.OcpFactory;

  const response = await client.getActiveContracts({
    parties: [systemOperatorParty],
    templateIds: [templateId],
  });

  for (const item of response) {
    const entry = item.contractEntry;
    if (!('JsActiveContract' in entry)) continue;

    const contract = entry.JsActiveContract;
    const payload = contract.createdEvent.createArgument as Record<string, unknown>;
    if (payload.system_operator === systemOperatorParty) {
      return contract.createdEvent.contractId;
    }
  }

  return null;
}

async function createOcpFactory(
  client: LedgerJsonApiClient,
  systemOperatorParty: string
): Promise<{ contractId: string; templateId: string }> {
  const { templateId } = Fairmint.OpenCapTable.OcpFactory.OcpFactory;

  console.log(`Creating OcpFactory contract...`);
  console.log(`  System operator: ${systemOperatorParty}`);

  const createArguments: Fairmint.OpenCapTable.OcpFactory.OcpFactory = {
    system_operator: systemOperatorParty,
  };

  const response = await client.submitAndWaitForTransaction({
    commands: [
      {
        CreateCommand: {
          templateId,
          createArguments,
        },
      },
    ],
    actAs: [systemOperatorParty],
  });

  const { events } = response.transaction;
  if (events.length === 0) {
    throw new Error('No events found in OcpFactory creation response');
  }

  const firstEvent = requireFirst(events, 'OcpFactory creation first event');

  if (!('CreatedEvent' in firstEvent)) {
    throw new Error('First event is not a CreatedEvent');
  }

  const { contractId } = firstEvent.CreatedEvent;

  console.log(`OcpFactory created: ${contractId}`);

  return { contractId, templateId };
}

export async function getOcpFactoryDisclosedContract(
  client: LedgerJsonApiClient,
  contractId: string
): Promise<DisclosedContract> {
  const events = await client.getEventsByContractId({ contractId });

  if (!events.created?.createdEvent.createdEventBlob) {
    throw new Error('Missing createdEventBlob for OcpFactory contract');
  }

  const { templateId } = Fairmint.OpenCapTable.OcpFactory.OcpFactory;

  return {
    contractId,
    templateId,
    createdEventBlob: events.created.createdEvent.createdEventBlob,
    // Callers set the synchronizer when they use the contract in a transaction.
    synchronizerId: '',
  };
}

export interface FeaturedAppRightResult {
  contractId: string;
  templateId: string;
  createdEventBlob: string;
  synchronizerId: string;
}

export async function lookupFeaturedAppRightViaScanApi(
  providerPartyId: string,
  synchronizerId: string
): Promise<FeaturedAppRightResult | null> {
  const encodedPartyId = encodeURIComponent(providerPartyId);

  // http.request rather than fetch(): nginx routes on `Host: scan.localhost`, Node's fetch() cannot override the Host
  // header, and Node does not resolve *.localhost subdomains.
  return new Promise((resolve) => {
    const http = require('http') as typeof import('http');

    const options = {
      hostname: '127.0.0.1',
      port: 4000,
      path: `/api/scan/v0/featured-apps/${encodedPartyId}`,
      method: 'GET',
      headers: {
        Host: 'scan.localhost',
      },
    };

    const req = http.request(options, (res) => {
      let data = '';
      res.on('data', (chunk: Buffer) => {
        data += chunk.toString();
      });
      res.on('end', () => {
        if (res.statusCode !== 200) {
          console.log(`   Scan API returned ${res.statusCode} for FeaturedAppRight lookup`);
          resolve(null);
          return;
        }

        try {
          const parsed = JSON.parse(data) as {
            featured_app_right: {
              contract_id: string;
              template_id: string;
              created_event_blob: string;
            } | null;
          };

          if (!parsed.featured_app_right) {
            resolve(null);
            return;
          }

          resolve({
            contractId: parsed.featured_app_right.contract_id,
            templateId: parsed.featured_app_right.template_id,
            createdEventBlob: parsed.featured_app_right.created_event_blob,
            synchronizerId,
          });
        } catch {
          console.log('   Failed to parse Scan API response');
          resolve(null);
        }
      });
    });

    req.on('error', (err: Error) => {
      console.log(`   FeaturedAppRight lookup failed: ${err.message}`);
      resolve(null);
    });

    req.end();
  });
}

/** Self-grant a FeaturedAppRight through AmuletRules_DevNet_FeatureApp, which needs no DSO approval on DevNet/LocalNet. */
export async function createFeaturedAppRight(
  client: LedgerJsonApiClient,
  providerParty: string,
  validatorClient: ValidatorApiClient
): Promise<FeaturedAppRightResult> {
  const amuletRulesResponse = await validatorClient.getAmuletRules();
  const amuletRulesContractId = amuletRulesResponse.amulet_rules.contract.contract_id;
  const amuletRulesTemplateId = amuletRulesResponse.amulet_rules.contract.template_id;
  const amuletRulesCreatedEventBlob = amuletRulesResponse.amulet_rules.contract.created_event_blob;
  const synchronizerId = amuletRulesResponse.amulet_rules.domain_id;

  console.log(`Creating FeaturedAppRight for party: ${providerParty}`);
  console.log(`  AmuletRules contract: ${amuletRulesContractId}`);

  // The disclosed AmuletRules contract provides visibility. The OAuth2 client has no CanReadAs for the DSO party, so do
  // not add it to readAs.
  const response = await client.submitAndWaitForTransaction({
    commands: [
      {
        ExerciseCommand: {
          templateId: amuletRulesTemplateId,
          contractId: amuletRulesContractId,
          choice: 'AmuletRules_DevNet_FeatureApp',
          choiceArgument: {
            provider: providerParty,
          },
        },
      },
    ],
    actAs: [providerParty],
    disclosedContracts: [
      {
        templateId: amuletRulesTemplateId,
        contractId: amuletRulesContractId,
        createdEventBlob: amuletRulesCreatedEventBlob,
        synchronizerId,
      },
    ],
  });

  const { events } = response.transaction;

  let featuredAppRightContractId: string | null = null;
  let featuredAppRightTemplateId: string | null = null;

  for (const event of events) {
    if ('CreatedEvent' in event) {
      const created = event.CreatedEvent;
      if (created.templateId.includes('FeaturedAppRight')) {
        featuredAppRightContractId = created.contractId;
        featuredAppRightTemplateId = created.templateId;
        break;
      }
    }
  }

  if (!featuredAppRightContractId || !featuredAppRightTemplateId) {
    throw new Error('FeaturedAppRight contract not found in AmuletRules_DevNet_FeatureApp response');
  }

  const contractEvents = await client.getEventsByContractId({ contractId: featuredAppRightContractId });
  if (!contractEvents.created?.createdEvent.createdEventBlob) {
    throw new Error('Missing createdEventBlob for FeaturedAppRight contract');
  }

  console.log(`FeaturedAppRight created: ${featuredAppRightContractId}`);

  return {
    contractId: featuredAppRightContractId,
    templateId: featuredAppRightTemplateId,
    createdEventBlob: contractEvents.created.createdEvent.createdEventBlob,
    synchronizerId,
  };
}

export interface AuthorizeIssuerResult {
  contractId: string;
  templateId: string;
  createdEventBlob: string;
  synchronizerId: string;
}

export async function authorizeIssuerWithFactory(
  client: LedgerJsonApiClient,
  ocpFactoryContractId: string,
  systemOperatorParty: string,
  issuerParty: string
): Promise<AuthorizeIssuerResult> {
  const factoryTemplateId = Fairmint.OpenCapTable.OcpFactory.OcpFactory.templateId;

  const choiceArguments: Fairmint.OpenCapTable.OcpFactory.AuthorizeIssuer = {
    issuer: issuerParty,
  };

  const response = await client.submitAndWaitForTransaction({
    commands: [
      {
        ExerciseCommand: {
          templateId: factoryTemplateId,
          contractId: ocpFactoryContractId,
          choice: 'AuthorizeIssuer',
          choiceArgument: choiceArguments,
        },
      },
    ],
    actAs: [systemOperatorParty],
  });

  const { events } = response.transaction;

  let authContractId: string | null = null;
  let foundTemplateId: string | null = null;
  let createdEventBlob: string | null = null;

  for (const event of events) {
    if ('CreatedEvent' in event) {
      const created = event.CreatedEvent;
      // The full template ID includes the package hash.
      if (created.templateId.includes('IssuerAuthorization')) {
        authContractId = created.contractId;
        foundTemplateId = created.templateId;
        createdEventBlob = created.createdEventBlob ?? null;
        break;
      }
    }
  }

  if (!authContractId || !foundTemplateId) {
    const eventTypes = events.map((e) => {
      if ('CreatedEvent' in e) return `Created: ${e.CreatedEvent.templateId}`;
      if ('ExercisedEvent' in e) return `Exercised: ${e.ExercisedEvent.choice}`;
      return 'Unknown';
    });
    throw new Error(
      `IssuerAuthorization contract not found in AuthorizeIssuer response. ` + `Events: ${eventTypes.join(', ')}`
    );
  }

  // getEventsByContractId may return 403 on LocalNet with OAuth2. An empty blob works when the party is a signatory.
  if (!createdEventBlob) {
    try {
      const contractEvents = await client.getEventsByContractId({ contractId: authContractId });
      createdEventBlob = contractEvents.created?.createdEvent.createdEventBlob ?? null;
    } catch {
      console.log('   Note: Could not fetch createdEventBlob, using empty string (works for signatories)');
      createdEventBlob = '';
    }
  }

  return {
    contractId: authContractId,
    templateId: foundTemplateId,
    createdEventBlob: createdEventBlob ?? '',
    synchronizerId: response.transaction.synchronizerId,
  };
}

/** Deploy the packages and create the OcpFactory, reusing whatever already exists. */
export async function deployAndCreateFactory(
  client: LedgerJsonApiClient,
  systemOperatorParty: string
): Promise<DeploymentResult> {
  const packagesDeployed = await arePackagesDeployed(client);

  let packageIds: string[];
  if (!packagesDeployed) {
    console.log('OCP packages not found on ledger, deploying...');
    packageIds = await deployContracts(client);
  } else {
    console.log('OCP packages already deployed on ledger');
    const { packageIds: existingIds } = await client.listPackages();
    packageIds = existingIds;
  }

  const existingFactoryId = await findExistingFactory(client, systemOperatorParty);

  if (existingFactoryId) {
    console.log(`Using existing OcpFactory: ${existingFactoryId}`);
    return {
      ocpFactoryContractId: existingFactoryId,
      ocpFactoryTemplateId: Fairmint.OpenCapTable.OcpFactory.OcpFactory.templateId,
      packageIds,
    };
  }

  const factory = await createOcpFactory(client, systemOperatorParty);

  return {
    ocpFactoryContractId: factory.contractId,
    ocpFactoryTemplateId: factory.templateId,
    packageIds,
  };
}
