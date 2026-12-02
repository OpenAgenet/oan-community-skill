// Copyright (c) 2026 OpenAgenet contributors
//
// Initial author: JINLIANG XU
// Email: jlxufly@gmail.com

export * from "./types.js";
export * from "./profiles.js";
export * from "./validation.js";
export * from "./registration.js";
export * from "./discovery.js";
export * from "./lifecycle.js";
export * from "./governance-assist.js";
export * from "./operator-assist.js";
export * from "./capability-assist.js";
export * from "./resource-description.js";
export * from "./query.js";
export * from "./identities.js";

import { createDefaultProfile } from "./profiles.js";
import {inspectCommunityEvidence, type CommunityEvidenceBackend} from './evidence.js';
import {communityVerifyIdentity,communityProtectedCall,type CommunityIdentityBackend} from './identity-backend.js';
import {COMMUNITY_IDENTITY_VERIFICATION_CAPABILITIES} from './identity-verification.js';
import {
  COMMUNITY_PRESENTATION_CAPABILITIES, communityExplainPresentationResult,
  communityPresentCredentials, communityRequestPresentation, type CommunityPresentationBackend
} from './presentation-backend.js';
export * from './evidence.js';
export * from './publication-backend.js';
import { discoverResourcesWithSkill } from "./discovery.js";
import { governanceAssistWithSkill } from "./governance-assist.js";
import { inspectLifecycleWithSkill } from "./lifecycle.js";
import { operatorAssistWithSkill } from "./operator-assist.js";
import {
  suggestCapabilityTagsWithSkill,
  suggestDiscoveryQueryWithSkill,
  suggestRegistrationMetadataWithSkill,
} from "./capability-assist.js";
import { registerResourceWithSkill } from "./registration.js";
import {
  draftRegistrationFromResourceDescriptionWithSkill,
  registerBatchFromResourceDescriptionsWithSkill,
  registerFromResourceDescriptionWithSkill,
} from "./resource-description.js";
import { validateRegistrationInput } from "./validation.js";
import { issueRegistrationCredentialWithSkill, reissueRegistrationCredentialWithSkill, revokeRegistrationCredentialWithSkill, queryResourceWithSkill, listResourcesWithSkill, registrationCredentialStatusWithSkill, registrationCredentialWithSkill,
  type ResourceQueryInput, type ResourceListInput, type RegistrationCredentialInput, type RegistrationCredentialIssueInput, type RegistrationCredentialReissueInput, type RegistrationCredentialRevokeInput } from "./query.js";
import type {
  DiscoveryQueryAssistInput,
  DiscoverySkillInput,
  GovernanceAssistInput,
  LifecycleSkillInput,
  OanSkillProfile,
  OperatorAssistInput,
  RegistrationMetadataAssistInput,
  RegistrationSkillInput,
  ResourceDescriptionBatchRegistrationInput,
  ResourceDescriptionRegistrationInput,
  ValidationSkillInput,
  CapabilityAssistInput,
} from "./types.js";

export class OanSkill {
  readonly profile: OanSkillProfile;

  constructor(profile: Partial<OanSkillProfile> = {}, private readonly options: { fetchImpl?: typeof fetch; evidenceBackend?: CommunityEvidenceBackend;identityBackend?:CommunityIdentityBackend;presentationBackend?:CommunityPresentationBackend } = {}) {
    this.profile = createDefaultProfile(profile);
  }

  validate(input: ValidationSkillInput) {
    return validateRegistrationInput(input);
  }

  /** L1 public evidence inspection; does not establish a mutual session or protect business calls. */
  verifyEvidence(input: Parameters<CommunityEvidenceBackend['verify']>[0]) {
    return inspectCommunityEvidence(input,this.options.evidenceBackend);
  }
  verifyIdentity(input:Parameters<typeof communityVerifyIdentity>[0]){return communityVerifyIdentity(input,this.options.identityBackend);}
  protectedCall(input:Parameters<typeof communityProtectedCall>[0]){return communityProtectedCall(input,this.options.identityBackend);}
  identityCapabilities(){return this.options.identityBackend?.capabilities??COMMUNITY_IDENTITY_VERIFICATION_CAPABILITIES;}
  requestPresentation(input:Parameters<typeof communityRequestPresentation>[0]){return communityRequestPresentation(input,this.options.presentationBackend);}
  presentCredentials(input:Parameters<typeof communityPresentCredentials>[0]){return communityPresentCredentials(input,this.options.presentationBackend);}
  explainPresentationResult(input:Parameters<typeof communityExplainPresentationResult>[0]){return communityExplainPresentationResult(input,this.options.presentationBackend);}
  presentationCapabilities(){return this.options.presentationBackend?.capabilities??COMMUNITY_PRESENTATION_CAPABILITIES;}

  register(input: RegistrationSkillInput) {
    return registerResourceWithSkill(this.profile, input, this.options);
  }

  draftRegistrationFromResourceDescription(input: ResourceDescriptionRegistrationInput) {
    return draftRegistrationFromResourceDescriptionWithSkill(input, this.profile, this.options);
  }

  registerFromResourceDescription(input: ResourceDescriptionRegistrationInput) {
    return registerFromResourceDescriptionWithSkill(this.profile, input, this.options);
  }

  registerBatchFromResourceDescriptions(input: ResourceDescriptionBatchRegistrationInput) {
    return registerBatchFromResourceDescriptionsWithSkill(this.profile, input, this.options);
  }

  discover(input: DiscoverySkillInput) {
    return discoverResourcesWithSkill(this.profile, input, this.options);
  }

  lifecycle(input: LifecycleSkillInput) {
    return inspectLifecycleWithSkill(this.profile, input, this.options);
  }

  queryResource(input: ResourceQueryInput) {
    return queryResourceWithSkill(this.profile, input, this.options);
  }

  listResources(input: ResourceListInput) {
    return listResourcesWithSkill(this.profile, input, this.options);
  }

  registrationCredentialStatus(resourceDid: string) {
    return registrationCredentialStatusWithSkill(this.profile, resourceDid, this.options);
  }

  registrationCredential(input: RegistrationCredentialInput) {
    return registrationCredentialWithSkill(this.profile,input,this.options);
  }

  issueRegistrationCredential(input: RegistrationCredentialIssueInput) {
    return issueRegistrationCredentialWithSkill(this.profile, input, this.options);
  }

  revokeRegistrationCredential(input: RegistrationCredentialRevokeInput) {
    return revokeRegistrationCredentialWithSkill(this.profile, input, this.options);
  }

  reissueRegistrationCredential(input: RegistrationCredentialReissueInput) {
    return reissueRegistrationCredentialWithSkill(this.profile, input, this.options);
  }

  async registrationDomains() {
    try {
      const {createOanClient} = await import("./client-factory.js");
      return {ok:true as const, data:await createOanClient(this.profile,this.options).getRegistrationDomainCatalog()};
    } catch(error) {
      return {ok:false as const, errorMessage:error instanceof Error ? error.message : String(error)};
    }
  }

  governanceAssist(input: GovernanceAssistInput) {
    return governanceAssistWithSkill(this.profile, input, this.options);
  }

  operatorAssist(input: OperatorAssistInput) {
    return operatorAssistWithSkill(this.profile, input, this.options);
  }

  capabilityAssist(input: CapabilityAssistInput) {
    return suggestCapabilityTagsWithSkill(this.profile, input, this.options);
  }

  registrationMetadataAssist(input: RegistrationMetadataAssistInput) {
    return suggestRegistrationMetadataWithSkill(this.profile, input, this.options);
  }

  discoveryQueryAssist(input: DiscoveryQueryAssistInput) {
    return suggestDiscoveryQueryWithSkill(this.profile, input, this.options);
  }
}

export * from "./runtime-handoff.js";

export * from "./identity-verification.js";
export * from './identity-backend.js';
export * from './presentation-backend.js';
