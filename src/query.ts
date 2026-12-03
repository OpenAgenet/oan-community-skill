import type {
  DiscoveryIndexResourceListResponse,
  RegistrarResourceListResponse,
  ResourcePackage,
} from "@openagenet/oan-sdk-ts/protocol-types";
import {
  assertDidOan,
  assertRegistrationCredentialContinuity,
  canonicalJson,
  createRegistrationCredentialRevokeRequest,
  parseRegistrationCredentialRevokeResponse,
  parseRegistrationCredentialStatusResponse,
  registrationCredentialRevokePath,
  validateCurrentCredentialStructure,
  type OanIdentityRecord,
} from "@openagenet/oan-sdk-ts";
import { createPrivateKey, sign, randomUUID } from "node:crypto";
import { link, mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { loadIdentityStoreSnapshot } from "@openagenet/oan-sdk-ts/identity-store-node";
import { resolveRegistrarDid } from "./registrar.js";
import { OanHttpError } from "@openagenet/oan-sdk-ts/client";
import {
  createOanClient,
  createSkillFetch,
  type SkillClientFactoryOptions,
} from "./client-factory.js";
import { selectRegistrarEndpoint } from "./profiles.js";
import type { OanSkillProfile, SkillActionResult } from "./types.js";
import { stringInput, objectInput } from "./input.js";
import type { RegistrationCredentialRevocationReason } from "@openagenet/oan-sdk-ts/protocol-types";

/** Public Registrar projection; hashes on older records may lack the algorithm prefix. */
export interface PublicRegistrationRecord {
  resourceDid: string;
  resourceType?: string;
  packageVersion?: string;
  didDocumentHash?: string;
  metadataHash?: string;
  packageHash?: string;
  authorizedDomains?: string[];
  submittedAt?: string;
  rootStatus?: string;
}
export interface RegistrationCredentialStatus {
  issuerDid: string;
  credentialId: string | null;
  subjectDid: string;
  status: string;
  reason?: string;
  observedAt: string;
}
export interface RegistrationCredentialResult {
  resourceDid: string;
  controllerDid: string;
  registrationCredential: unknown;
}

export interface ResourceQueryInput {
  resourceDid: string;
  source?: "registrar" | "discovery";
}
export interface ResourceQueryOutput {
  resourceDid: string;
  source: "registrar" | "discovery";
  record?: PublicRegistrationRecord;
  package?: ResourcePackage | null;
}
export type ResourceListInput =
  | { source: "registrar"; afterDid?: string | null; limit?: number }
  | {
      source: "discovery";
      afterCursor?: number | null;
      afterResourceDid?: string | null;
      limit?: number;
    };
export interface RegistrationCredentialInput {
  resourceDid: string;
  identityDir?: string;
  controllerIdentityId?: string;
  controllerIdentity?: OanIdentityRecord;
}

export interface RegistrationCredentialIssueInput extends RegistrationCredentialInput {
  operation: "initial_issue" | "reissue";
  currentCredentialId?: string;
  idempotencyKey: string;
}

export interface RegistrationCredentialRevokeInput extends RegistrationCredentialInput {
  credentialId: string;
  reasonCode: RegistrationCredentialRevocationReason;
  idempotencyKey: string;
  currentCredential?: Readonly<Record<string, unknown>>;
}

export interface RegistrationCredentialRevokeResult {
  status: "revoked";
  credentialId: string;
  requestId: string;
  deliveryStatus?: string;
  statusReference: string;
  confirmedFromStatus: boolean;
}

export interface RegistrationCredentialReissueInput extends RegistrationCredentialInput {
  currentCredentialId: string;
  idempotencyKey: string;
  credentialOutputPath: string;
  currentCredential?: Readonly<Record<string, unknown>>;
}

export interface RegistrationCredentialReissueResult {
  response: Record<string, unknown>;
  credentialOutputPath: string;
}

function validateLifecycleCurrentCredential(
  credential: unknown,
  credentialId: string,
  resourceDid: string,
  registrarDid: string,
  registrarEndpoint: string,
  mismatchCode: string,
  statusReferenceCode: string,
): { record: Record<string, unknown>; statusReference: string } {
  if (!credential || typeof credential !== "object" || Array.isArray(credential)
    || (credential as Record<string, unknown>).id !== credentialId) throw new Error(mismatchCode);
  try { validateCurrentCredentialStructure(credential as Record<string, unknown>); }
  catch { throw new Error(mismatchCode); }
  const record = credential as Record<string, unknown>;
  const subject = record.credentialSubject;
  if (record.issuer !== registrarDid || !subject || typeof subject !== "object" || Array.isArray(subject)
    || (subject as Record<string, unknown>).id !== resourceDid) throw new Error(mismatchCode);
  const status = record.credentialStatus;
  const statusReference = status && typeof status === "object" && !Array.isArray(status)
    ? String((status as Record<string, unknown>).id ?? "") : "";
  let statusUrl: URL;
  let registrarUrl: URL;
  try { statusUrl = new URL(statusReference); registrarUrl = new URL(registrarEndpoint); }
  catch { throw new Error(statusReferenceCode); }
  const registrarPath = registrarUrl.pathname.endsWith("/") ? registrarUrl.pathname : `${registrarUrl.pathname}/`;
  if (!statusReference || statusUrl.origin !== registrarUrl.origin || !statusUrl.pathname.startsWith(registrarPath)) {
    throw new Error(statusReferenceCode);
  }
  return { record, statusReference };
}

export async function revokeRegistrationCredentialWithSkill(
  profile: OanSkillProfile,
  input: RegistrationCredentialRevokeInput,
  options: SkillClientFactoryOptions = {},
): Promise<SkillActionResult<RegistrationCredentialRevokeResult>> {
  try {
    objectInput(input, "input");
    assertDidOan(input.resourceDid);
    stringInput(input.credentialId, "credentialId");
    stringInput(input.idempotencyKey, "idempotencyKey");
    if (input.idempotencyKey.length < 16 || input.idempotencyKey.length > 256
      || input.idempotencyKey.trim() !== input.idempotencyKey) {
      throw new Error("credential_revocation_idempotency_key_invalid");
    }
    const snapshot = input.controllerIdentity ? undefined : await loadIdentityStoreSnapshot(input.identityDir);
    const identity = input.controllerIdentity ?? [...snapshot!.subjects, ...snapshot!.agents]
      .find(record => record.id === input.controllerIdentityId);
    if (!identity) throw new Error("controller_identity_required");
    let credential: unknown = input.currentCredential;
    if (credential === undefined) {
      const current = await registrationCredentialWithSkill(profile, {
        resourceDid: input.resourceDid,
        controllerIdentity: identity,
      }, options);
      if (!current.ok) throw new Error(current.errorMessage ?? "registration_credential_required");
      credential = current.data?.registrationCredential;
    }
    const registrarDid = await resolveRegistrarDid(profile, undefined, options);
    const endpoint = selectRegistrarEndpoint(profile);
    if (!endpoint) throw new Error("missing_registrar_endpoint");
    const { record: credentialRecord, statusReference } = validateLifecycleCurrentCredential(
      credential, input.credentialId, input.resourceDid, registrarDid, endpoint,
      "credential_revocation_current_credential_mismatch",
      "credential_revocation_status_reference_invalid",
    );
    const signer = {
      algorithm: "Ed25519" as const,
      keyId: identity.verificationMethodId,
      async publicKey() { return structuredClone(identity.publicKeyJwk) as any; },
      async signPreparedInput(bytes: Uint8Array) {
        return new Uint8Array(sign(null, Buffer.from(bytes),
          createPrivateKey({ key: identity.privateKeyJwk, format: "jwk" })));
      },
    };
    const request = await createRegistrationCredentialRevokeRequest({
      credentialId: input.credentialId,
      controllerDid: identity.did,
      registrarDid,
      controllerDidDocument: identity.didDocument,
      reasonCode: input.reasonCode,
      idempotencyKey: input.idempotencyKey,
      nonce: randomUUID(),
      signer,
    });
    const { assertPublicMaterial } = await import("./registration.js");
    assertPublicMaterial(request);
    const statusUrl = new URL(statusReference);
    let receipt: ReturnType<typeof parseRegistrationCredentialRevokeResponse> | undefined;
    try {
      const response = await createSkillFetch(profile, options.fetchImpl)(
        `${endpoint}${registrationCredentialRevokePath(input.credentialId)}`,
        { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(request) },
      );
      const value = await response.json();
      if (!response.ok) throw new OanHttpError(response.status, response.url, value);
      receipt = parseRegistrationCredentialRevokeResponse(value, input.credentialId);
    } catch (error) {
      if (error instanceof OanHttpError) throw error;
    }
    const statusResponse = await createSkillFetch(profile, options.fetchImpl)(statusUrl);
    const status = await statusResponse.json();
    if (!statusResponse.ok) {
      throw new Error("credential_revocation_status_not_confirmed");
    }
    let statusRecord: ReturnType<typeof parseRegistrationCredentialStatusResponse>;
    try {
      statusRecord = parseRegistrationCredentialStatusResponse(status, {
        issuerDid: registrarDid,
        credentialId: input.credentialId,
        subjectDid: input.resourceDid,
        state: "revoked",
      });
    } catch {
      throw new Error("credential_revocation_status_not_confirmed");
    }
    const requestId = receipt?.requestId
      ?? (typeof statusRecord.requestId === "string" ? statusRecord.requestId : undefined);
    const deliveryStatus = receipt?.deliveryStatus
      ?? (typeof statusRecord.deliveryStatus === "string" ? statusRecord.deliveryStatus : undefined);
    if (!requestId) throw new Error("credential_revocation_receipt_not_confirmed");
    return { ok: true, data: {
      status: "revoked", credentialId: input.credentialId,
      requestId, ...(deliveryStatus ? { deliveryStatus } : {}),
      statusReference, confirmedFromStatus: receipt === undefined,
    } };
  } catch (error) {
    return failure(error);
  }
}

export async function reissueRegistrationCredentialWithSkill(
  profile: OanSkillProfile,
  input: RegistrationCredentialReissueInput,
  options: SkillClientFactoryOptions = {},
): Promise<SkillActionResult<RegistrationCredentialReissueResult>> {
  try {
    objectInput(input, "input");
    assertDidOan(input.resourceDid);
    stringInput(input.currentCredentialId, "currentCredentialId", true);
    stringInput(input.idempotencyKey, "idempotencyKey", true);
    stringInput(input.credentialOutputPath, "credentialOutputPath", true);
    let previous: unknown = input.currentCredential;
    if (previous === undefined) {
      const current = await registrationCredentialWithSkill(profile, input, options);
      if (!current.ok) throw new Error(current.errorMessage ?? "registration_credential_required");
      previous = current.data?.registrationCredential;
    }
    if (!previous || typeof previous !== "object" || Array.isArray(previous)
      || (previous as Record<string, unknown>).id !== input.currentCredentialId) {
      throw new Error("credential_reissue_current_credential_mismatch");
    }
    const registrarDid = await resolveRegistrarDid(profile, undefined, options);
    const endpoint = selectRegistrarEndpoint(profile);
    if (!endpoint) throw new Error("missing_registrar_endpoint");
    validateLifecycleCurrentCredential(
      previous, input.currentCredentialId, input.resourceDid, registrarDid, endpoint,
      "credential_reissue_current_credential_mismatch",
      "credential_reissue_status_reference_invalid",
    );
    const issued = await issueRegistrationCredentialWithSkill(profile, {
      ...input, operation: "reissue",
    }, options);
    if (!issued.ok || !issued.data || typeof issued.data !== "object" || Array.isArray(issued.data)) {
      throw new Error(issued.errorMessage ?? "credential_reissue_failed");
    }
    const response = issued.data as Record<string, unknown>;
    const replacement = response.credential;
    if (!replacement || typeof replacement !== "object" || Array.isArray(replacement)) {
      throw new Error("invalid_credential_issue_response");
    }
    assertRegistrationCredentialContinuity(previous as Record<string, unknown>,
      replacement as Record<string, unknown>, input.resourceDid);
    const outputPath = await saveCredentialAtomically(input.credentialOutputPath, replacement);
    return { ok: true, data: { response: structuredClone(response), credentialOutputPath: outputPath } };
  } catch (error) {
    return failure(error);
  }
}

async function saveCredentialAtomically(path: string, credential: unknown): Promise<string> {
  const target = resolve(path);
  await mkdir(dirname(target), { recursive: true, mode: 0o700 });
  try {
    const existing = JSON.parse(await readFile(target, "utf8"));
    if (canonicalJson(existing) === canonicalJson(credential)) return target;
    throw new Error("credential_output_conflict");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const temporary = `${target}.${randomUUID()}.tmp`;
  await writeFile(temporary, JSON.stringify(credential, null, 2) + "\n", {
    encoding: "utf8", mode: 0o600, flag: "wx",
  });
  try {
    await link(temporary, target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    const existing = JSON.parse(await readFile(target, "utf8"));
    if (canonicalJson(existing) !== canonicalJson(credential)) throw new Error("credential_output_conflict");
  } finally {
    await unlink(temporary).catch(() => {});
  }
  return target;
}

export async function issueRegistrationCredentialWithSkill(
  profile: OanSkillProfile,
  input: RegistrationCredentialIssueInput,
  options: SkillClientFactoryOptions = {},
): Promise<SkillActionResult<unknown>> {
  try {
    objectInput(input, "input");
    assertDidOan(input.resourceDid);
    stringInput(input.idempotencyKey, "idempotencyKey");
    if (input.currentCredentialId !== undefined) stringInput(input.currentCredentialId, "currentCredentialId");
    if (!["initial_issue", "reissue"].includes(input.operation)
      || input.idempotencyKey.length < 16 || input.idempotencyKey.length > 256
      || (input.operation === "initial_issue" && input.currentCredentialId !== undefined)
      || (input.operation === "reissue" && !input.currentCredentialId)) {
      throw new Error("credential_issue_operation_conflict");
    }
    const snapshot = input.controllerIdentity ? undefined : await loadIdentityStoreSnapshot(input.identityDir);
    const identity = input.controllerIdentity ?? [...snapshot!.subjects, ...snapshot!.agents]
      .find(record => record.id === input.controllerIdentityId);
    if (!identity) throw new Error("controller_identity_required");
    const registrarDid = await resolveRegistrarDid(profile, undefined, options);
    const path = `/resources/${encodeURIComponent(input.resourceDid)}/registration-credential/issue`;
    const challenge = {
      resourceDid: input.resourceDid,
      controllerDid: identity.did,
      verificationMethod: identity.verificationMethodId,
      purpose: "registration-credential-issue",
      audience: registrarDid,
      control: {
        operation: input.operation,
        ...(input.currentCredentialId ? { currentCredentialId: input.currentCredentialId } : {}),
        idempotencyKey: input.idempotencyKey,
      },
      nonce: randomUUID(),
      created: new Date().toISOString(),
    };
    const signature = sign(null, Buffer.from(canonicalJson(challenge), "utf8"),
      createPrivateKey({ key: identity.privateKeyJwk, format: "jwk" }));
    const body = {
      challenge,
      controllerDidDocument: identity.didDocument,
      proof: {
        type: "Ed25519Signature2020",
        creator: identity.verificationMethodId,
        verificationMethod: identity.verificationMethodId,
        created: challenge.created,
        proofPurpose: "capabilityInvocation",
        proofValue: `z${base58(signature)}`,
      },
    };
    const { assertPublicMaterial } = await import("./registration.js");
    assertPublicMaterial(body);
    const response = await createSkillFetch(profile, options.fetchImpl)(
      `${selectRegistrarEndpoint(profile)}${path}`,
      { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
    );
    const result = await response.json();
    if (!response.ok) throw new OanHttpError(response.status, response.url, result);
    return { ok: true, data: validateCredentialIssueResponse(result, {
      resourceDid: input.resourceDid,
      operation: input.operation,
      currentCredentialId: input.currentCredentialId,
    }) };
  } catch (error) {
    return failure(error);
  }
}

function validateCredentialIssueResponse(value: unknown, expected: {
  resourceDid: string;
  operation: "initial_issue" | "reissue";
  currentCredentialId?: string;
}): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("invalid_credential_issue_response");
  }
  const response = structuredClone(value) as Record<string, unknown>;
  const credential = response.credential;
  if (response.status !== "issued" || response.operation !== expected.operation
    || response.resourceDid !== expected.resourceDid
    || !Number.isSafeInteger(response.generation) || Number(response.generation) < 1
    || !credential || typeof credential !== "object" || Array.isArray(credential)) {
    throw new Error("invalid_credential_issue_response");
  }
  try {
    validateCurrentCredentialStructure(credential as Record<string, unknown>);
  } catch {
    throw new Error("invalid_credential_issue_response");
  }
  const parsed = credential as Record<string, unknown>;
  const subject = parsed.credentialSubject as Record<string, unknown> | undefined;
  if (subject?.id !== expected.resourceDid
    || (expected.operation === "reissue" && parsed.id === expected.currentCredentialId)) {
    throw new Error("invalid_credential_issue_response");
  }
  return response;
}

/** Uses the node's controller-bound query protocol; no registration write or key upload. */
export async function registrationCredentialWithSkill(
  profile: OanSkillProfile,
  input: RegistrationCredentialInput,
  options: SkillClientFactoryOptions = {},
): Promise<SkillActionResult<RegistrationCredentialResult>> {
  try {
    objectInput(input, "input");
    stringInput(input.identityDir, "identityDir");
    stringInput(input.controllerIdentityId, "controllerIdentityId");
    assertDidOan(input.resourceDid);
    const snapshot = input.controllerIdentity
      ? undefined
      : await loadIdentityStoreSnapshot(input.identityDir);
    const identity =
      input.controllerIdentity ??
      [...snapshot!.subjects, ...snapshot!.agents].find(
        (r) => r.id === input.controllerIdentityId,
      );
    if (!identity) throw new Error("controller_identity_required");
    const registrarDid = await resolveRegistrarDid(profile, undefined, options);
    const path = `/resources/${encodeURIComponent(input.resourceDid)}/registration-credential`;
    const challenge = {
      method: "POST",
      path,
      resourceDid: input.resourceDid,
      controllerDid: identity.did,
      verificationMethod: identity.verificationMethodId,
      purpose: "registration-credential-query",
      requestTimestamp: new Date().toISOString(),
      requestNonce: randomUUID(),
      aud: registrarDid,
      protocolVersion: "oan-registration-credential-query-v1",
    };
    const signature = sign(
      null,
      Buffer.from(canonicalJson(challenge), "utf8"),
      createPrivateKey({ key: identity.privateKeyJwk, format: "jwk" }),
    );
    const proof = {
      type: "Ed25519Signature2020",
      created: challenge.requestTimestamp,
      proofPurpose: "capabilityInvocation",
      verificationMethod: identity.verificationMethodId,
      proofValue: `z${base58(signature)}`,
    };
    const body = {
      challenge,
      controllerDidDocument: identity.didDocument,
      proof,
    };
    const { assertPublicMaterial } = await import("./registration.js");
    assertPublicMaterial(body);
    const response = await createSkillFetch(profile, options.fetchImpl)(
      `${selectRegistrarEndpoint(profile)}${path}`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      },
    );
    const result = await response.json();
    if (!response.ok)
      throw new OanHttpError(response.status, response.url, result);
    return { ok: true, data: result };
  } catch (error) {
    return failure(error);
  }
}

function base58(bytes: Uint8Array): string {
  const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let number = BigInt(`0x${Buffer.from(bytes).toString("hex")}`),
    output = "";
  while (number > 0n) {
    output = alphabet[Number(number % 58n)] + output;
    number /= 58n;
  }
  for (const byte of bytes) {
    if (byte !== 0) break;
    output = "1" + output;
  }
  return output;
}

export async function queryResourceWithSkill(
  profile: OanSkillProfile,
  input: ResourceQueryInput,
  options: SkillClientFactoryOptions = {},
): Promise<SkillActionResult<ResourceQueryOutput>> {
  try {
    objectInput(input, "input");
    assertDidOan(input.resourceDid);
    const client = createOanClient(profile, options);
    const source = input.source ?? "discovery";
    if (source !== "registrar" && source !== "discovery")
      throw new Error("invalid_resource_query_source");
    const data: ResourceQueryOutput =
      source === "registrar"
        ? {
            resourceDid: input.resourceDid,
            source,
            record: (await client.getRegistrarResource(
              input.resourceDid,
            )) as PublicRegistrationRecord,
          }
        : { source, ...(await client.getDiscoveryResource(input.resourceDid)) };
    if (
      source === "registrar" &&
      data.record?.resourceDid !== input.resourceDid
    )
      throw new Error("invalid_registrar_record_response");
    if (data.resourceDid !== input.resourceDid)
      throw new Error("resource_response_did_mismatch");
    return { ok: true, data };
  } catch (error) {
    return failure(error);
  }
}

export async function listResourcesWithSkill(
  profile: OanSkillProfile,
  input: ResourceListInput,
  options: SkillClientFactoryOptions = {},
): Promise<
  SkillActionResult<
    RegistrarResourceListResponse | DiscoveryIndexResourceListResponse
  >
> {
  try {
    objectInput(input, "input");
    if (input.source !== "registrar" && input.source !== "discovery")
      throw new Error("invalid_resource_list_source");
    const limit = input.limit ?? 20;
    const cursorDid =
      input.source === "registrar" ? input.afterDid : input.afterResourceDid;
    if (cursorDid !== undefined && cursorDid !== null) {
      stringInput(cursorDid, "pagination DID", true);
      assertDidOan(cursorDid);
    }
    if (!Number.isInteger(limit) || limit < 1 || limit > 100)
      throw new Error("page_limit_must_be_between_1_and_100");
    if (
      input.source === "discovery" &&
      input.afterCursor !== undefined &&
      input.afterCursor !== null &&
      (!Number.isSafeInteger(input.afterCursor) || input.afterCursor < 0)
    )
      throw new Error("invalid_discovery_cursor");
    const client = createOanClient(profile, options);
    const data =
      input.source === "registrar"
        ? await client.getRegistrarResourcesPage({ ...input, limit })
        : await client.getDiscoveryIndexResourcesPage({
            ...input,
            afterCursor: input.afterCursor ?? 0,
            limit,
          });
    return { ok: true, data };
  } catch (error) {
    return failure(error);
  }
}

export async function registrationCredentialStatusWithSkill(
  profile: OanSkillProfile,
  resourceDid: string,
  options: SkillClientFactoryOptions = {},
): Promise<SkillActionResult<RegistrationCredentialStatus>> {
  try {
    assertDidOan(resourceDid);
    const endpoint = selectRegistrarEndpoint(profile);
    if (!endpoint) throw new Error("missing_registrar_endpoint");
    const response = await createSkillFetch(
      profile,
      options.fetchImpl,
    )(`${endpoint}/resources/${encodeURIComponent(resourceDid)}/status`);
    const body = await response.json();
    if (!response.ok)
      throw new OanHttpError(response.status, response.url, body);
    return { ok: true, data: body };
  } catch (error) {
    return failure(error);
  }
}

function failure(error: unknown): SkillActionResult<never> {
  return {
    ok: false,
    errorCategory:
      error instanceof OanHttpError && error.status === 404
        ? "resource not found"
        : "query error",
    errorMessage:
      error instanceof OanHttpError
        ? `${error.message}: ${JSON.stringify(error.body)}`
        : error instanceof Error
          ? error.message
          : String(error),
    suggestedNextActions: [
      ...(error instanceof OanHttpError && error.status === 403
        ? [
            "VC retrieval requires the registered controller's local identity and a stored Registrar access binding. Preserve the original registration receipt; older/self-controlled records may not allow retrieval.",
          ]
        : []),
      "Check the selected node, resource DID, and pagination cursor. A resource absent from Discovery may still be registered.",
    ],
  };
}
