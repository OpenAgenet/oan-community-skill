import assert from "node:assert/strict";
import { mkdtemp, rm, readFile, readdir, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  OanSkill,
  createDefaultProfile,
  selectRegistrarEndpoint,
  selectDiscoveryEndpoint,
  listLocalIdentities,
} from "../src/index.js";
import { loadIdentityStoreSnapshot } from "@openagenet/oan-sdk-ts/identity-store-node";
import {
  hashDidDocumentWithProof,
  hashRegistrationPackageBinding,
} from "@openagenet/oan-sdk-ts";
import { createHash, createPublicKey, verify } from "node:crypto";
import { canonicalJson } from "@openagenet/oan-sdk-ts";
import type { ResourceRegistrationSubmission } from "@openagenet/oan-sdk-ts/protocol-types";
import {
  parseDidOanDocument,
  verifyDidOanDataIntegrity,
} from "@openagenet/oan-sdk-ts/protocol-types";
import { documentLoader as securityLoader } from "ed25519-signature-2020-context";
import { createSkillFetch } from "../src/client-factory.js";
import { OanHttpError } from "@openagenet/oan-sdk-ts/client";
function decodeSignature(encoded: string): Buffer {
  const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  let value = 0n;
  for (const char of encoded) {
    assert(alphabet.includes(char));
    value = value * 58n + BigInt(alphabet.indexOf(char));
  }
  let hex = value.toString(16);
  if (hex.length % 2) hex = "0" + hex;
  return Buffer.concat([Buffer.alloc(encoded.match(/^1*/)![0].length), Buffer.from(hex, "hex")]);
}
async function verifyDocument(document: any): Promise<void> {
  const documentLoader = async (url: string): Promise<any> => {
    if (url === document.id)
      return { contextUrl: null, documentUrl: url, document };
    if (url === "https://www.w3.org/ns/did/v1")
      return {
        contextUrl: null,
        documentUrl: url,
        document: {
          "@context": {
            id: "@id",
            type: "@type",
            controller: "https://w3id.org/security#controller",
            verificationMethod: "https://w3id.org/security#verificationMethod",
            authentication: "https://w3id.org/security#authenticationMethod",
            assertionMethod: "https://w3id.org/security#assertionMethod",
            capabilityInvocation:
              "https://w3id.org/security#capabilityInvocationMethod",
            service: "https://www.w3.org/ns/did#service",
            serviceEndpoint: "https://www.w3.org/ns/did#serviceEndpoint",
          },
        },
      };
    if (url === "https://openagenet.xyz/did-oan-specs/v1")
      return {
        contextUrl: null,
        documentUrl: url,
        document: {
          "@context": {
            "@vocab": "https://openagenet.xyz/did-oan-specs#",
            oanMetadata: "https://openagenet.xyz/did-oan-specs#oanMetadata",
            externalIdentifiers: {
              "@id": "https://openagenet.xyz/did-oan-specs#externalIdentifiers",
              "@context": {
                id: {
                  "@id":
                    "https://openagenet.xyz/did-oan-specs#externalIdentifierId",
                  "@type": "http://www.w3.org/2001/XMLSchema#string",
                },
                resolutionServiceEndpoint: {
                  "@id":
                    "https://openagenet.xyz/did-oan-specs#resolutionServiceEndpoint",
                  "@type": "http://www.w3.org/2001/XMLSchema#string",
                },
              },
            },
          },
        },
      };
    return securityLoader(url);
  };
  await verifyDidOanDataIntegrity(
    document,
    document.verificationMethod[0].publicKeyJwk,
    { documentLoader },
  );
}
const registrarDid = "did:oan:2Xr85:HmxwAudrBEA87hc6tv9JQx91cNfLqHwv";
const requests: Array<{ url: string; body?: any }> = [];
const posts: ResourceRegistrationSubmission[] = [];
let rejectRegistration = false;
let omitIssuedCredentialProofContext = false;
let revocationCredential: Record<string, unknown> | undefined;
let revokedCredentialId: string | undefined;
let uncertainRevocationWrite = true;
let statusIssuerDid = registrarDid;
let replacementCredentialId = "urn:uuid:replacement";
let registrationCredentialReadCount = 0;
const mock = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = String(input);
  const body = init?.body ? JSON.parse(String(init.body)) : undefined;
  requests.push({ url, body });
  assert(
    !url.includes("openagenet.xyz"),
    `custom-only leaked to official: ${url}`,
  );
  assert(!JSON.stringify(body ?? {}).includes("privateKeyJwk"));
  const json = (value: unknown, status = 200) =>
    new Response(JSON.stringify(value), {
      status,
      headers: { "content-type": "application/json" },
    });
  if (url.endsWith("/registrar/status")) return json({ registrarDid });
  if (url.endsWith("/resources/register")) {
    posts.push(body);
    const wireMetadata = body.didDocument.oanMetadata;
    assert(Array.isArray(wireMetadata.capabilityTags), "Rust serializes default metadata capabilityTags");
    assert(Array.isArray(wireMetadata.resourceDescription.capabilityTags), "Rust serializes default description capabilityTags");
    assert(Array.isArray(wireMetadata.resourceDescription.useCaseExamples), "Rust serializes default useCaseExamples");
    // Run with the oan-crypto hash_did_document example to verify the real
    // Rust deserialize/serialize/hash contract rather than a JS hash mock.
    if (process.env.OAN_RUST_HASH_DID_DOCUMENT) {
      const documentPath = join(dir, "public-did-for-rust.json");
      await writeFile(documentPath, JSON.stringify(body.didDocument), "utf8");
      const rust = spawnSync(process.env.OAN_RUST_HASH_DID_DOCUMENT, [documentPath], { encoding: "utf8" });
      assert.equal(rust.status, 0, rust.stderr);
      assert.equal(body.didDocumentHash, rust.stdout.trim(), "actual Rust DID hash must match signed submission");
    }
    for (const field of ["credentialRequirements", "implementationLinks", "protocolBindings", "externalIdentifiers"]) {
      assert.notDeepEqual(body.didDocument.oanMetadata[field], [],
        `Rust omits empty ${field}; signing and hashing must use that same wire shape`);
    }
    parseDidOanDocument(body.didDocument);
    await verifyDocument(body.didDocument);
    if (body.controllerAuthorizationProof) {
      assert([body.controllerAuthorizationProof.challenge.controllerDid, body.controllerAuthorizationProof.challenge.verificationMethod].includes(body.controllerAuthorizationProof.proof.creator), "Rust requires controller proof creator");
      const doc = body.controllerAuthorizationProof.controllerDidDocument;
      await verifyDocument(doc);
      const bundle = body.controllerAuthorizationProof;
      const method = doc.verificationMethod.find((entry: any) => entry.id === bundle.challenge.verificationMethod);
      assert(verify(null, Buffer.from(canonicalJson(bundle.challenge), "utf8"),
        createPublicKey({ key: method.publicKeyJwk, format: "jwk" }),
        decodeSignature(bundle.proof.proofValue.slice(1))),
        "adding creator must preserve canonical challenge signature validity");
    }
    assert.equal(
      body.didDocumentHash,
      `sha256:${await hashDidDocumentWithProof(body.didDocument)}`,
    );
    assert.equal(
      body.packageHash,
      `sha256:${await hashRegistrationPackageBinding(body)}`,
    );
    assert.equal(
      body.subjectControlProof.challenge.didDocumentHash,
      body.didDocumentHash,
    );
    assert.equal(body.subjectControlProof.challenge.registrarDid, registrarDid);
    const metadata = body.didDocument.oanMetadata;
    const rootMetadata = {
      resourceDid: body.resourceDid,
      resourceType: body.resourceType,
      subjectType: metadata.subjectType,
      publisherDid: metadata.publisherDid,
      subjectDid: body.resourceDid,
      name: body.metadata.name,
      description: body.metadata.description ?? "",
      capabilityTags: body.metadata.capabilityTags ?? [],
      authorizedDomains: metadata.authorizedDomains,
      protocolBindings: metadata.protocolBindings ?? [],
      services: body.didDocument.service ?? [],
      lifecycleState: body.metadata.lifecycleState ?? "active",
      packageVersion: body.packageVersion,
      packageHash: "",
      metadataHash: "",
      hashAlgorithm: body.hashAlgorithm,
      updatedAt: body.subjectControlProof.verifiedAt,
    };
    assert.equal(
      body.metadataHash,
      `sha256:${createHash("sha256").update(canonicalJson(rootMetadata), "utf8").digest("hex")}`,
      "Root metadata hash must match final proof timestamp",
    );
    return rejectRegistration
      ? json({ message: "unauthorized_domains" }, 403)
      : json({ status: "submitted", resourceDid: body.resourceDid });
  }
  if (url.endsWith("/registration-credential")) {
    registrationCredentialReadCount += 1;
    const alphabet =
      "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
    let value = 0n;
    for (const char of body.proof.proofValue.slice(1))
      value = value * 58n + BigInt(alphabet.indexOf(char));
    let hex = value.toString(16);
    if (hex.length % 2) hex = "0" + hex;
    const bytes = Buffer.concat([
      Buffer.alloc(body.proof.proofValue.slice(1).match(/^1*/)[0].length),
      Buffer.from(hex, "hex"),
    ]);
    const method = body.controllerDidDocument.verificationMethod.find(
      (m: any) => m.id === body.challenge.verificationMethod,
    );
    assert(
      verify(
        null,
        Buffer.from(canonicalJson(body.challenge), "utf8"),
        createPublicKey({ key: method.publicKeyJwk, format: "jwk" }),
        bytes,
      ),
    );
    assert.equal(body.challenge.aud, registrarDid);
    assert.equal(body.challenge.path, new URL(url).pathname);
    return json({
      resourceDid: body.challenge.resourceDid,
      registrationCredential: revocationCredential ?? { type: ["VerifiableCredential"] },
    });
  }
  if (/\/credentials\/[^/]+\/revoke$/.test(new URL(url).pathname)) {
    const method = body.controllerDidDocument.verificationMethod.find(
      (entry: any) => entry.id === body.challenge.verificationMethod,
    );
    assert(verify(null, Buffer.from(canonicalJson(body.challenge), "utf8"),
      createPublicKey({ key: method.publicKeyJwk, format: "jwk" }),
      decodeSignature(body.proof.proofValue.slice(1))));
    assert.equal(body.challenge.credentialId, revocationCredential?.id);
    assert.equal(body.challenge.purpose, "credential-revocation");
    revokedCredentialId = body.challenge.credentialId;
    if (uncertainRevocationWrite) {
      uncertainRevocationWrite = false;
      throw new Error("connection closed after commit");
    }
    return json({ status: "revoked", credentialId: revokedCredentialId,
      requestId: "root-proxy-request-1", deliveryStatus: "ready" });
  }
  if (url.endsWith("/credentials/status-1")) return json({
    issuerDid: statusIssuerDid, credentialId: revokedCredentialId ?? revocationCredential?.id,
    subjectDid: (revocationCredential?.credentialSubject as any)?.id,
    state: revokedCredentialId ? "revoked" : "active", updatedAt: new Date().toISOString(),
    nextUpdate: new Date(Date.now() + 30_000).toISOString(),
    ...(revokedCredentialId ? { requestId: "root-proxy-request-1", deliveryStatus: "ready" } : {}),
  });
  if (url.endsWith("/registration-credential/issue")) {
    const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
    let value = 0n;
    for (const char of body.proof.proofValue.slice(1)) value = value * 58n + BigInt(alphabet.indexOf(char));
    let hex = value.toString(16);
    if (hex.length % 2) hex = "0" + hex;
    const bytes = Buffer.concat([
      Buffer.alloc(body.proof.proofValue.slice(1).match(/^1*/)[0].length),
      Buffer.from(hex, "hex"),
    ]);
    const method = body.controllerDidDocument.verificationMethod.find(
      (entry: any) => entry.id === body.challenge.verificationMethod,
    );
    assert(verify(null, Buffer.from(canonicalJson(body.challenge), "utf8"),
      createPublicKey({ key: method.publicKeyJwk, format: "jwk" }), bytes));
    assert.equal(body.challenge.audience, registrarDid);
    assert.equal(body.challenge.purpose, "registration-credential-issue");
    const reissue = body.challenge.control.operation === "reissue";
    return json({
      status: "issued",
      operation: body.challenge.control.operation,
      resourceDid: body.challenge.resourceDid,
      generation: reissue ? 2 : 1,
      credential: {
        "@context": ["https://www.w3.org/ns/credentials/v2", "https://www.openagenet.xyz/ns/credentials"],
        id: reissue ? replacementCredentialId : "urn:uuid:current",
        type: ["VerifiableCredential", "ExampleCredential"],
        issuer: registrarDid,
        validFrom: "2026-11-29T00:00:00.000Z",
        credentialSubject: { id: body.challenge.resourceDid },
        credentialStatus: {
          id: reissue ? "https://r.test/credentials/status-2" : "https://r.test/credentials/status-1",
          type: "OANCredentialStatus",
        },
        proof: {
          ...(!omitIssuedCredentialProofContext ? {
            "@context": ["https://www.w3.org/ns/credentials/v2", "https://www.openagenet.xyz/ns/credentials"],
          } : {}),
          type: "DataIntegrityProof", cryptosuite: "eddsa-jcs-2022",
          created: "2026-11-29T00:00:00.000Z", proofPurpose: "assertionMethod",
          verificationMethod: `${registrarDid}#key-multikey`, proofValue: `z${"1".repeat(64)}`,
        },
      },
    });
  }
  if (url.endsWith("/discovery/resources/query"))
    return json({
      discoveryDid: "test",
      candidates: [],
      createdAt: new Date().toISOString(),
    });
  if (url.endsWith("/discovery/query/explain"))
    return json({ error: "unsupported" }, 404);
  if (url.includes("/discovery/index/resources?"))
    return json({
      items: [],
      count: 0,
      afterCursor: 0,
      nextCursor: 0,
      nextResourceDid: null,
      hasMore: false,
    });
  if (url.includes("/resources?"))
    return json({
      items: [],
      count: 0,
      afterDid: null,
      nextDid: null,
      hasMore: false,
    });
  if (url.endsWith("/visibility")) return json({ visible: [] });
  if (url.endsWith("/status")) return json({ status: "active" });
  if (url.includes("/discovery/index/resources/"))
    return json({
      resourceDid: decodeURIComponent(url.split("/").at(-1)!),
      package: null,
    });
  if (url.includes("/resources/"))
    return json({
      record: { resourceDid: decodeURIComponent(url.split("/").at(-1)!) },
    });
  return json({ error: "not_found" }, 404);
}) as typeof fetch;

assert.equal(
  selectRegistrarEndpoint(createDefaultProfile()),
  "https://www.openagenet.xyz",
);
let requestWrites = 0;
const retryFetch = createSkillFetch(
  createDefaultProfile({ retryPolicy: { maxAttempts: 3, delayMs: 0 } }),
  (async () => {
    requestWrites++;
    throw new Error("network failed");
  }) as typeof fetch,
);
await assert.rejects(
  () =>
    retryFetch(
      new Request("https://r.test/resources/register", {
        method: "POST",
        body: "{}",
      }),
    ),
  /network failed/,
);
assert.equal(
  requestWrites,
  1,
  "Request objects with POST must never be replayed",
);
let htmlCalls = 0;
const htmlFetch = createSkillFetch(
  createDefaultProfile({ retryPolicy: { maxAttempts: 3, delayMs: 0 } }),
  (async () => {
    htmlCalls++;
    return new Response("<html>route not found</html>", {
      status: 404,
      headers: { "content-type": "text/html" },
    });
  }) as typeof fetch,
);
await assert.rejects(
  () => htmlFetch("https://r.test/missing"),
  (error) =>
    error instanceof OanHttpError &&
    error.status === 404 &&
    JSON.stringify(error.body).includes("route not found"),
);
assert.equal(htmlCalls, 1);
assert.equal(
  selectDiscoveryEndpoint(createDefaultProfile()),
  "https://www.openagenet.xyz",
);
assert.equal(
  selectRegistrarEndpoint(
    createDefaultProfile({ nodeSelectionMode: "custom-only" }),
  ),
  undefined,
);
assert.equal(
  selectRegistrarEndpoint(
    createDefaultProfile({
      nodeSelectionMode: "custom-preferred",
      customRegistrarEndpoints: ["https://r.test/"],
    }),
  ),
  "https://r.test",
);
assert.equal(
  selectRegistrarEndpoint(
    createDefaultProfile({ customRegistrarEndpoints: ["https://r.test"] }),
  ),
  "https://www.openagenet.xyz",
);
const dir = await mkdtemp(join(tmpdir(), "oan-current-contract-"));
try {
  const skill = new OanSkill(
    {
      nodeSelectionMode: "custom-only",
      registrarEndpoint: "https://r.test",
      discoveryEndpoint: "https://d.test",
      retryPolicy: { maxAttempts: 1, delayMs: 0 },
    },
    { fetchImpl: mock },
  );
  const register = async (
    type: "skill" | "controller" | "agent_service" | "mcp_server" | "tool_api",
    label: string,
    controllerIdentityId?: string,
  ) =>
    skill.register({
      identityDir: dir,
      controllerIdentityId,
      generateIdentity: {
        resourceLabel: label,
        resourceType: type,
        authorizedDomains: ["technology"],
        endpoint:
          type === "controller" ? undefined : "https://example.org/skill",
        description: "Contract test",
      },
    });
  const controller = await register("controller", "Controller");
  assert(controller.ok, controller.errorMessage ?? "controller failed");
  const validController = structuredClone(posts.at(-1)!);
  for (const field of ["capabilityTags", "useCaseExamples"] as const) {
    const incomplete = structuredClone(validController);
    delete incomplete.didDocument.oanMetadata!.resourceDescription![field];
    const validation = skill.validate({ submission: incomplete });
    assert(!validation.ok, `missing ${field} must fail before submission`);
    assert.equal(validation.errorCategory, "wire compatibility error");
    assert(validation.errorMessage?.includes(`resourceDescription.${field}`));
  }
  assert.deepEqual(validController.didDocument.oanMetadata!.capabilityTags, []);
  assert.deepEqual(validController.didDocument.oanMetadata!.resourceDescription!.capabilityTags, []);
  assert.deepEqual(validController.didDocument.oanMetadata!.resourceDescription!.useCaseExamples, []);
  const controllerId = controller.data!.agentIdentity!.id;
  const saved = (await loadIdentityStoreSnapshot(dir)).subjects.find(
    (r) => r.id === controllerId,
  )!;
  assert(saved.did.startsWith("did:oan:HmxwA:"));
  assert(saved.didDocument.proof);
  const controllerUpdate = await skill.register({
    identityDir: dir,
    agentIdentityId: controllerId,
    generateIdentity: {
      resourceType: "controller",
      resourceLabel: "Controller",
      authorizedDomains: ["technology"],
      packageVersion: "1.0.1",
    },
  });
  assert(
    controllerUpdate.ok,
    controllerUpdate.errorMessage ?? "controller update failed",
  );
  assert.equal(controllerUpdate.data!.agentIdentity!.did, saved.did);
  assert.equal((await loadIdentityStoreSnapshot(dir)).subjects.length, 1);
  // Use the latest signed document after the controller version update.
  saved.didDocument = (await loadIdentityStoreSnapshot(dir)).subjects.find(
    (record) => record.id === controllerId,
  )!.didDocument;
  for (const type of ["agent_service", "skill", "mcp_server", "tool_api"] as const) {
    for (const owner of [undefined, controllerId]) {
      const registered = await register(type, `Matrix ${type} ${owner ?? "self"}`, owner);
      assert(registered.ok, registered.errorMessage ?? `${type} registration failed`);
      assert.equal(posts.at(-1)!.resourceType, type);
    }
    const described = await skill.registerFromResourceDescription({
      identityDir: dir,
      text: `Resource for ${type} workflow automation and documented structured results.`,
      overrides: { name: `Description matrix ${type}`, resourceType: type,
        externalIdentifiers: [{ id: saved.did }],
        implementationLinks: [{ relation: "source", targetDid: saved.did, targetType: "controller" }],
        endpoint: "https://example.org/resource", version: "3.22.2", authorizedDomains: ["technology"] },
    });
    assert(described.ok, described.errorMessage ?? `${type} description registration failed`);
    const document = posts.at(-1)!.didDocument;
    assert.equal(document.service![0].version, "3.22.2");
    assert.equal(document.oanMetadata!.externalIdentifiers![0].id, `OAN id: ${saved.did}`);
    assert(document.oanMetadata!.implementationLinks!.some(link => link.targetDid === saved.did));
    assert.equal(document.oanMetadata!.resourceDescription!.version, "3.22.2");
  }
  const external = await register(
    "skill",
    "External controller resource",
    controllerId,
  );
  assert(external.ok, external.errorMessage ?? "external failed");
  const missingCreator = structuredClone(posts.at(-1)!);
  delete missingCreator.controllerAuthorizationProof!.proof.creator;
  assert.equal(skill.validate({ submission: missingCreator }).errorCategory, "controller authorization error");

  const missingControllerDid = structuredClone(posts.at(-1)!);
  missingControllerDid.didDocument.controller = saved.did;
  delete missingControllerDid.didDocument.oanMetadata?.controllerDid;
  const missingControllerDidResult = skill.validate({ submission: missingControllerDid });
  assert.equal(missingControllerDidResult.ok, false);
  assert.equal(missingControllerDidResult.errorMessage, "external_controller_metadata_required");

  const multipleControllers = structuredClone(posts.at(-1)!);
  multipleControllers.didDocument.controller = [saved.did, "did:oan:HmxwA:2LmNo3PqRsTuVwXyZaBcDeFgHiJkLmNo"];
  multipleControllers.didDocument.oanMetadata!.controllerDid = saved.did;
  const multipleControllersResult = skill.validate({ submission: multipleControllers });
  assert.equal(multipleControllersResult.ok, false);
  assert.equal(multipleControllersResult.errorMessage, "multiple_controllers_not_supported");
  for (const field of ["resourceDid", "controllerDid", "didDocumentHash", "metadataHash", "publisherDid", "purpose", "registrarDid", "nonce", "expiresAt"] as const) {
    const invalid = structuredClone(posts.at(-1)!);
    (invalid.controllerAuthorizationProof!.challenge as unknown as Record<string, unknown>)[field] = field === "nonce" ? "" : "invalid";
    assert.equal(skill.validate({ submission: invalid }).errorCategory, "controller authorization error",
      `reject broken controller authorization ${field}`);
  }
  assert.deepEqual(
    posts.at(-1)!.controllerAuthorizationProof!.controllerDidDocument,
    saved.didDocument,
  );
  assert(
    (
      await skill.registrationCredential({
        resourceDid: external.data!.registration.resourceDid,
        identityDir: dir,
        controllerIdentityId: controllerId,
      })
    ).ok,
  );
  const issued = await skill.issueRegistrationCredential({
    resourceDid: external.data!.registration.resourceDid,
    identityDir: dir,
    controllerIdentityId: controllerId,
    operation: "initial_issue",
    idempotencyKey: "community-issue-0001",
  });
  assert(issued.ok, issued.errorMessage ?? "registration credential issue failed");
  revocationCredential = structuredClone((issued.data as any).credential);
  revocationCredential!.credentialStatus = {
    id: "https://r.test/credentials/status-1", type: "OANCredentialStatus",
  };
  const revoked = await skill.revokeRegistrationCredential({
    resourceDid: external.data!.registration.resourceDid,
    identityDir: dir,
    controllerIdentityId: controllerId,
    credentialId: String(revocationCredential!.id),
    reasonCode: "controller_request",
    idempotencyKey: "community-revoke-0001",
  });
  assert(revoked.ok, revoked.errorMessage ?? "registration credential revocation failed");
  assert.equal(revoked.data?.requestId, "root-proxy-request-1");
  assert.equal(revoked.data?.confirmedFromStatus, true);
  const readsBeforeLocalRevoke = registrationCredentialReadCount;
  const revokedFromLocalReceipt = await skill.revokeRegistrationCredential({
    resourceDid: external.data!.registration.resourceDid,
    identityDir: dir,
    controllerIdentityId: controllerId,
    credentialId: String(revocationCredential!.id),
    reasonCode: "controller_request",
    idempotencyKey: "community-revoke-local-receipt-0001",
    currentCredential: revocationCredential,
  });
  assert(revokedFromLocalReceipt.ok, revokedFromLocalReceipt.errorMessage ?? "local receipt revocation failed");
  assert.equal(
    registrationCredentialReadCount,
    readsBeforeLocalRevoke,
    "a supplied registration receipt must not trigger protected credential retrieval",
  );
  const mismatchedLocalCredential = await skill.revokeRegistrationCredential({
    resourceDid: external.data!.registration.resourceDid,
    identityDir: dir,
    controllerIdentityId: controllerId,
    credentialId: String(revocationCredential!.id),
    reasonCode: "controller_request",
    idempotencyKey: "community-revoke-local-receipt-0002",
    currentCredential: { ...revocationCredential!, id: "urn:uuid:wrong" },
  });
  assert.equal(mismatchedLocalCredential.ok, false);
  assert.equal(mismatchedLocalCredential.errorMessage, "credential_revocation_current_credential_mismatch");
  assert.equal(registrationCredentialReadCount, readsBeforeLocalRevoke);
  for (const [name, currentCredential, expected] of [
    ["issuer", { ...revocationCredential!, issuer: "did:oan:2Xr85:2LmNo3PqRsTuVwXyZaBcDeFgHiJkLmNo" }, "credential_revocation_current_credential_mismatch"],
    ["subject", { ...revocationCredential!, credentialSubject: { id: "did:oan:2Xr85:other1111111111111111111111111111" } }, "credential_revocation_current_credential_mismatch"],
    ["status origin", { ...revocationCredential!, credentialStatus: { id: "https://other.test/credentials/status-1", type: "OANCredentialStatus" } }, "credential_revocation_status_reference_invalid"],
    ["structure", { ...revocationCredential!, proof: undefined }, "credential_revocation_current_credential_mismatch"],
  ] as const) {
    const rejected = await skill.revokeRegistrationCredential({
      resourceDid: external.data!.registration.resourceDid,
      identityDir: dir,
      controllerIdentityId: controllerId,
      credentialId: String(revocationCredential!.id),
      reasonCode: "controller_request",
      idempotencyKey: `community-revoke-invalid-${name.replace(" ", "-")}-0001`,
      currentCredential,
    });
    assert.equal(rejected.ok, false, name);
    assert.equal(rejected.errorMessage, expected, name);
  }
  const replacementPath = join(dir, "lifecycle", "registration-vc-replacement.json");
  const reissued = await skill.reissueRegistrationCredential({
    resourceDid: external.data!.registration.resourceDid,
    identityDir: dir,
    controllerIdentityId: controllerId,
    currentCredentialId: String(revocationCredential!.id),
    idempotencyKey: "community-reissue-0001",
    credentialOutputPath: replacementPath,
  });
  assert(reissued.ok, reissued.errorMessage ?? "registration credential reissue failed");
  assert.equal(reissued.data?.credentialOutputPath, replacementPath);
  assert.equal(JSON.parse(await readFile(replacementPath, "utf8")).id, "urn:uuid:replacement");
  const localReplacementPath = join(dir, "lifecycle", "registration-vc-local-replacement.json");
  const readsBeforeLocalReissue = registrationCredentialReadCount;
  const reissuedFromLocalReceipt = await skill.reissueRegistrationCredential({
    resourceDid: external.data!.registration.resourceDid,
    identityDir: dir,
    controllerIdentityId: controllerId,
    currentCredentialId: String(revocationCredential!.id),
    idempotencyKey: "community-reissue-local-receipt-0001",
    credentialOutputPath: localReplacementPath,
    currentCredential: revocationCredential,
  });
  assert(reissuedFromLocalReceipt.ok, reissuedFromLocalReceipt.errorMessage ?? "local receipt reissue failed");
  assert.equal(JSON.parse(await readFile(localReplacementPath, "utf8")).id, "urn:uuid:replacement");
  assert.equal(
    registrationCredentialReadCount,
    readsBeforeLocalReissue,
    "a supplied registration receipt must not trigger protected credential retrieval during reissue",
  );
  for (const [name, currentCredential, expected] of [
    ["issuer", { ...revocationCredential!, issuer: "did:oan:2Xr85:2LmNo3PqRsTuVwXyZaBcDeFgHiJkLmNo" }, "credential_reissue_current_credential_mismatch"],
    ["subject", { ...revocationCredential!, credentialSubject: { id: "did:oan:2Xr85:other1111111111111111111111111111" } }, "credential_reissue_current_credential_mismatch"],
    ["status", { ...revocationCredential!, credentialStatus: { id: "https://other.test/credentials/status-1", type: "OANCredentialStatus" } }, "credential_reissue_status_reference_invalid"],
  ] as const) {
    const rejected = await skill.reissueRegistrationCredential({
      resourceDid: external.data!.registration.resourceDid,
      identityDir: dir,
      controllerIdentityId: controllerId,
      currentCredentialId: String(revocationCredential!.id),
      idempotencyKey: `community-reissue-invalid-${name}-0001`,
      credentialOutputPath: join(dir, "lifecycle", `invalid-${name}.json`),
      currentCredential,
    });
    assert.equal(rejected.ok, false, name);
    assert.equal(rejected.errorMessage, expected, name);
  }
  const reissuedRetry = await skill.reissueRegistrationCredential({
    resourceDid: external.data!.registration.resourceDid,
    identityDir: dir,
    controllerIdentityId: controllerId,
    currentCredentialId: String(revocationCredential!.id),
    idempotencyKey: "community-reissue-0001",
    credentialOutputPath: replacementPath,
  });
  assert(reissuedRetry.ok, reissuedRetry.errorMessage ?? "idempotent credential reissue failed");
  replacementCredentialId = "urn:uuid:conflicting-replacement";
  const conflictingOutput = await skill.reissueRegistrationCredential({
    resourceDid: external.data!.registration.resourceDid,
    identityDir: dir,
    controllerIdentityId: controllerId,
    currentCredentialId: String(revocationCredential!.id),
    idempotencyKey: "community-reissue-0002",
    credentialOutputPath: replacementPath,
  });
  replacementCredentialId = "urn:uuid:replacement";
  assert.equal(conflictingOutput.ok, false);
  assert.equal(conflictingOutput.errorMessage, "credential_output_conflict");
  assert.equal(JSON.parse(await readFile(replacementPath, "utf8")).id, "urn:uuid:replacement");
  statusIssuerDid = "did:oan:2Xr85:2LmNo3PqRsTuVwXyZaBcDeFgHiJkLmNo";
  const forgedStatus = await skill.revokeRegistrationCredential({
    resourceDid: external.data!.registration.resourceDid,
    identityDir: dir,
    controllerIdentityId: controllerId,
    credentialId: String(revocationCredential!.id),
    reasonCode: "controller_request",
    idempotencyKey: "community-revoke-0002",
  });
  statusIssuerDid = registrarDid;
  assert.equal(forgedStatus.ok, false);
  assert.equal(forgedStatus.errorMessage, "credential_revocation_status_not_confirmed");
  omitIssuedCredentialProofContext = true;
  const missingProofContext = await skill.issueRegistrationCredential({
    resourceDid: external.data!.registration.resourceDid,
    identityDir: dir,
    controllerIdentityId: controllerId,
    operation: "initial_issue",
    idempotencyKey: "community-issue-0003",
  });
  omitIssuedCredentialProofContext = false;
  assert.equal(missingProofContext.ok, false);
  assert.equal(missingProofContext.errorMessage, "invalid_credential_issue_response");
  const invalidReissue = await skill.issueRegistrationCredential({
    resourceDid: external.data!.registration.resourceDid,
    identityDir: dir,
    controllerIdentityId: controllerId,
    operation: "reissue",
    idempotencyKey: "community-issue-0002",
  });
  assert.equal(invalidReissue.ok, false);
  assert.equal(invalidReissue.errorMessage, "credential_issue_operation_conflict");
  const managed = (await loadIdentityStoreSnapshot(dir)).agents.find(record => record.did === external.localIdentity!.did)!;
  const customDraft = structuredClone(posts.find(post => post.resourceDid === managed.did)!);
  customDraft.didDocument.service![0].version = "interface-v2";
  customDraft.didDocument.service!.push({
    id: `${managed.did}#health`, type: "HealthEndpoint", serviceEndpoint: "https://example.org/health", version: "health-v1",
  });
  const resigned = await skill.register({
    submission: customDraft, resourceIdentity: managed,
    controllerIdentityId: controllerId, identityDir: dir,
  });
  assert(resigned.ok, resigned.errorMessage ?? "external controller re-sign failed");
  assert.equal(posts.at(-1)!.didDocument.service![0].version, "interface-v2", "explicit service versions must survive re-signing");
  assert.equal(posts.at(-1)!.didDocument.service![1].version, "health-v1", "auxiliary service version must not become package version");
  assert.deepEqual(posts.at(-1)!.controllerAuthorizationProof!.controllerDidDocument, saved.didDocument);
  const self = await register("skill", "Self");
  assert(self.ok, self.errorMessage ?? "self failed");
  assert.equal(posts.at(-1)!.didDocument.controller, posts.at(-1)!.resourceDid);
  const resourceAsController = await register(
    "skill",
    "Child of self resource",
    self.data!.agentIdentity!.id,
  );
  assert(
    resourceAsController.ok,
    resourceAsController.errorMessage ?? "child failed",
  );
  assert.equal(
    posts.at(-1)!.controllerAuthorizationProof!.controllerDidDocument
      .oanMetadata!.resourceType,
    "skill",
  );
  const signed = structuredClone(posts.at(-1)!);
  const replay = await skill.register({ submission: signed, identityDir: dir });
  assert(replay.ok, replay.errorMessage ?? "signed failed");
  assert.deepEqual(posts.at(-1), signed);
  const tampered = structuredClone(signed);
  tampered.didDocumentHash = "sha256:changed";
  const count = posts.length;
  assert(!(await skill.register({ submission: tampered })).ok);
  assert.equal(posts.length, count);
  assert(
    !(
      await skill.register({
        identityDir: dir,
        controllerIdentityId: "missing",
        generateIdentity: { resourceType: "skill", resourceLabel: "Missing" },
      })
    ).ok,
  );
  assert(
    !(
      await skill.register({
        registrarDid: "did:oan:P9aBc:2LmNo3PqRsTuVwXyZaBcDeFgHiJkLmNo",
        generateIdentity: {
          resourceType: "skill",
          resourceLabel: "Wrong node",
        },
      })
    ).ok,
  );
  rejectRegistration = true;
  const rejected = await register("skill", "Rejected");
  assert(!rejected.ok);
  assert(rejected.localIdentity?.did);
  assert.equal(rejected.identityDir, dir);
  assert.equal(posts.length, count + 1);
  rejectRegistration = false;
  const retryRejected = await register("skill", "Rejected");
  assert(retryRejected.ok, retryRejected.errorMessage ?? "retry rejected identity failed");
  assert.equal(retryRejected.localIdentity?.did, rejected.localIdentity.did,
    "retry after Registrar rejection must reuse the same DID");
  const discover = await skill.discover({
    query: { query: "contract", limit: 3 },
  });
  assert(discover.ok);
  assert.equal(discover.stage, undefined);
  assert.equal(discover.data!.explanation, undefined);
  assert(!(await skill.discover({ query: { limit: 0 } })).ok);
  const invalidStart = requests.length;
  for (const query of [
    { query: 42 },
    { capabilityTags: "software" },
    { searchMode: "semantic" },
    { versionMode: "exact" },
    { limit: "5" },
    { resourceType: "wrong" },
  ]) {
    assert(!(await skill.discover({ query: query as any })).ok);
  }
  assert.equal(
    requests.length,
    invalidStart,
    "invalid JSON must fail before network access",
  );
  assert(
    !(await skill.listResources({ source: "registrar", afterDid: 42 } as any))
      .ok,
  );
  assert(
    !(
      await skill.draftRegistrationFromResourceDescription({
        overrides: { authorizedDomains: "technology" },
      } as any)
    ).ok,
  );
  assert.throws(() =>
    createDefaultProfile({ customRegistrarEndpoints: "https://r.test" } as any),
  );
  assert.throws(() =>
    createDefaultProfile({ allowDirectRootInspection: "false" } as any),
  );
  assert(
    (await skill.queryResource({ resourceDid: saved.did, source: "registrar" }))
      .ok,
  );
  assert((await skill.queryResource({ resourceDid: saved.did })).ok);
  assert((await skill.listResources({ source: "registrar", limit: 2 })).ok);
  assert((await skill.listResources({ source: "discovery", limit: 2 })).ok);
  assert(!(await skill.listResources({ source: "discovery", limit: 1000 })).ok);
  assert((await skill.registrationCredentialStatus(saved.did)).ok);
  const missing = new OanSkill(
    { nodeSelectionMode: "custom-only" },
    { fetchImpl: mock },
  );
  const before = requests.length;
  assert(!(await missing.discover({ query: {} })).ok);
  assert.equal(requests.length, before);
  const description = {
    text: "A useful Chinese and English software documentation service.",
    identityDir: dir,
    overrides: {
      resourceType: "skill" as const,
      name: "Description resource",
      endpoint: "https://example.org/tool",
      authorizedDomains: ["technology"],
    },
  };
  const drafted =
    await skill.draftRegistrationFromResourceDescription(description);
  assert(drafted.ok, drafted.errorMessage ?? "draft failed");
  assert.equal(drafted.data!.submission!.didDocument.oanMetadata!.externalIdentifiers, undefined,
    "default description draft must omit external identifiers");
  const withExternal = await skill.draftRegistrationFromResourceDescription({
    ...description, agentIdentityId: drafted.data!.agentIdentity!.id,
    overrides: { ...description.overrides, externalIdentifiers: [{ id: saved.did }] },
  });
  assert(withExternal.ok, withExternal.errorMessage ?? "external ID draft failed");
  const withoutExternal = await skill.draftRegistrationFromResourceDescription({
    ...description, agentIdentityId: drafted.data!.agentIdentity!.id,
  });
  assert(withoutExternal.ok, withoutExternal.errorMessage ?? "default reused draft failed");
  assert.equal(withoutExternal.data!.submission!.didDocument.oanMetadata!.externalIdentifiers, undefined,
    "reused identity must not silently carry forward a previously supplied external ID");
  const retryDraft = await skill.draftRegistrationFromResourceDescription(description);
  assert(retryDraft.ok, retryDraft.errorMessage ?? "retry draft failed");
  assert.equal(retryDraft.data!.submission!.resourceDid, drafted.data!.submission!.resourceDid,
    "default draft retry must reuse the pending resource DID");
  assert(
    !(
      await skill.draftRegistrationFromResourceDescription({
        ...description,
        overrides: {
          ...description.overrides,
          authorizedDomains: ["*", "technology"],
        },
      })
    ).ok,
  );
  assert(drafted.data!.agentIdentity?.id);
  assert.equal(drafted.data!.identityDir, dir);
  assert.equal(
    drafted.data!.submission!.didDocument.oanMetadata!.packageInfo!.packageHash,
    undefined,
    "do not invent an artifact hash from a description",
  );
  const stored = await loadIdentityStoreSnapshot(dir);
  const beforeAgents = stored.agents.length;
  assert(
    (
      await skill.register({
        submission: drafted.data!.submission!,
        identityDir: dir,
      })
    ).ok,
  );
  assert.equal(
    (await loadIdentityStoreSnapshot(dir)).agents.length,
    beforeAgents,
  );
  assert.equal(
    (await (await import("../src/registration-state.js")).loadIdentityStoreSnapshot(dir)).agents.find(record => record.did === drafted.data!.submission!.resourceDid)?.profile.metadata?.registrationState,
    "registered", "accepted signed drafts must mark their stored identity registered",
  );
  assert(
    (
      await skill.registerFromResourceDescription({
        ...description,
        reuseAgentIdentity: true,
      })
    ).ok,
  );
  const batch = await skill.registerBatchFromResourceDescriptions({
    identityDir: dir,
    items: [
      { text: "bad", overrides: { resourceType: "invalid" as any } },
      { ...description },
    ],
  });
  assert.equal(batch.data!.results.length, 2);
  assert.equal(batch.data!.summary.registered, 1);
  assert(!batch.ok);
  assert(batch.data!.results[1].registration);
  assert(batch.data!.results[1].agentIdentity?.id);
  const controlledDescription = await skill.registerFromResourceDescription({
    ...description,
    controllerIdentityId: controllerId,
  });
  assert(
    controlledDescription.ok,
    controlledDescription.errorMessage ?? "description controller failed",
  );
  assert.equal(posts.at(-1)!.didDocument.oanMetadata!.controllerDid, saved.did);
  const updateControlled = await skill.registerFromResourceDescription({
    ...description,
    agentIdentityId: controlledDescription.data!.agentIdentity!.id,
  });
  assert(
    updateControlled.ok,
    updateControlled.errorMessage ?? "controller reuse failed",
  );
  const listed = await listLocalIdentities({ identityDir: dir });
  assert(listed.ok);
  assert(listed.data!.items.some((item) => item.id === controllerId));
  assert(!JSON.stringify(listed).includes("privateKey"));
  assert(!(await missing.lifecycle({ resourceDid: saved.did })).ok);
  assert(!requests.some((r) => /\/root\/|\/cdn\//.test(r.url)));
  console.log("current protocol contracts passed");
} finally {
  await rm(dir, { recursive: true, force: true });
}
