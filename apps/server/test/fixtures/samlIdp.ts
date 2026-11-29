/**
 * sso: a SAML identity provider for tests — a locally generated RSA key and self-signed
 * certificate (openssl), IdP metadata, and signed / unsigned / tampered SAML responses.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { randomBytes } from 'node:crypto';
import { SignedXml } from 'xml-crypto';

export interface TestKeyPair {
  keyPem: string;
  certPem: string;
  certB64: string;
}

export function makeKeyPair(cn = 'test-idp', days = 30): TestKeyPair {
  const dir = mkdtempSync(path.join(tmpdir(), 'huddle-saml-'));
  try {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', path.join(dir, 'k.pem'), '-out', path.join(dir, 'c.pem'), '-days', String(days), '-subj', `/CN=${cn}`], {
      stdio: 'ignore',
    });
    const keyPem = readFileSync(path.join(dir, 'k.pem'), 'utf8');
    const certPem = readFileSync(path.join(dir, 'c.pem'), 'utf8');
    return { keyPem, certPem, certB64: certPem.replace(/-----(BEGIN|END) CERTIFICATE-----|\s+/g, '') };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export const IDP_ENTITY_ID = 'https://idp.example.test/saml';
export const IDP_SSO_URL = 'https://idp.example.test/sso';

export function idpMetadata(certB64: string, entityId = IDP_ENTITY_ID, ssoUrl = IDP_SSO_URL) {
  return `<?xml version="1.0"?>
<md:EntityDescriptor xmlns:md="urn:oasis:names:tc:SAML:2.0:metadata" entityID="${entityId}">
  <md:IDPSSODescriptor WantAuthnRequestsSigned="false" protocolSupportEnumeration="urn:oasis:names:tc:SAML:2.0:protocol">
    <md:KeyDescriptor use="signing"><ds:KeyInfo xmlns:ds="http://www.w3.org/2000/09/xmldsig#"><ds:X509Data><ds:X509Certificate>${certB64}</ds:X509Certificate></ds:X509Data></ds:KeyInfo></md:KeyDescriptor>
    <md:NameIDFormat>urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress</md:NameIDFormat>
    <md:SingleSignOnService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST" Location="${ssoUrl}/post"/>
    <md:SingleSignOnService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect" Location="${ssoUrl}"/>
  </md:IDPSSODescriptor>
</md:EntityDescriptor>`;
}

/** The AuthnRequest ID inside a redirect-binding URL. */
export function requestIdFrom(url: string): { id: string; relayState: string; xml: string } {
  const u = new URL(url);
  const xml = inflateRawSync(Buffer.from(u.searchParams.get('SAMLRequest') ?? '', 'base64')).toString('utf8');
  return { id: /ID="([^"]+)"/.exec(xml)?.[1] ?? '', relayState: u.searchParams.get('RelayState') ?? '', xml };
}

export interface ResponseOptions {
  keys: TestKeyPair;
  acs: string;
  audience: string;
  issuer?: string;
  inResponseTo?: string | null;
  nameId: string;
  attributes?: Record<string, string | string[]>;
  /** Seconds from now. */
  notBefore?: number;
  notOnOrAfter?: number;
  recipient?: string;
  sign?: 'assertion' | 'response' | 'both' | 'none';
  assertionId?: string;
  /** Change the NameID after signing (tampering). */
  tamperNameId?: string;
}

const iso = (offsetSec: number) => new Date(Date.now() + offsetSec * 1000).toISOString();
const xmlEsc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

function signXml(xml: string, keys: TestKeyPair, xpath: string, issuerXpath: string) {
  const sig = new SignedXml({
    privateKey: keys.keyPem,
    publicCert: keys.certPem,
    signatureAlgorithm: 'http://www.w3.org/2001/04/xmldsig-more#rsa-sha256',
    canonicalizationAlgorithm: 'http://www.w3.org/2001/10/xml-exc-c14n#',
  });
  sig.addReference({
    xpath,
    transforms: ['http://www.w3.org/2000/09/xmldsig#enveloped-signature', 'http://www.w3.org/2001/10/xml-exc-c14n#'],
    digestAlgorithm: 'http://www.w3.org/2001/04/xmlenc#sha256',
  });
  sig.computeSignature(xml, { location: { reference: issuerXpath, action: 'after' } });
  return sig.getSignedXml();
}

/** A base64 SAMLResponse as an IdP would POST it to the ACS. */
export function samlResponse(o: ResponseOptions): string {
  const issuer = o.issuer ?? IDP_ENTITY_ID;
  const aid = o.assertionId ?? `_a${randomBytes(12).toString('hex')}`;
  const irt = o.inResponseTo ? ` InResponseTo="${o.inResponseTo}"` : '';
  const nb = iso(o.notBefore ?? -60);
  const noa = iso(o.notOnOrAfter ?? 300);
  const attrs = Object.entries(o.attributes ?? {})
    .map(
      ([k, v]) =>
        `<saml:Attribute Name="${xmlEsc(k)}" NameFormat="urn:oasis:names:tc:SAML:2.0:attrname-format:basic">${(Array.isArray(v) ? v : [v])
          .map((x) => `<saml:AttributeValue xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:type="xs:string">${xmlEsc(x)}</saml:AttributeValue>`)
          .join('')}</saml:Attribute>`,
    )
    .join('');
  const assertion = `<saml:Assertion xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="${aid}" Version="2.0" IssueInstant="${iso(0)}"><saml:Issuer>${issuer}</saml:Issuer><saml:Subject><saml:NameID Format="urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress">${xmlEsc(o.nameId)}</saml:NameID><saml:SubjectConfirmation Method="urn:oasis:names:tc:SAML:2.0:cm:bearer"><saml:SubjectConfirmationData${irt} NotOnOrAfter="${noa}" Recipient="${o.recipient ?? o.acs}"/></saml:SubjectConfirmation></saml:Subject><saml:Conditions NotBefore="${nb}" NotOnOrAfter="${noa}"><saml:AudienceRestriction><saml:Audience>${o.audience}</saml:Audience></saml:AudienceRestriction></saml:Conditions><saml:AuthnStatement AuthnInstant="${iso(0)}" SessionIndex="${aid}"><saml:AuthnContext><saml:AuthnContextClassRef>urn:oasis:names:tc:SAML:2.0:ac:classes:PasswordProtectedTransport</saml:AuthnContextClassRef></saml:AuthnContext></saml:AuthnStatement><saml:AttributeStatement>${attrs}</saml:AttributeStatement></saml:Assertion>`;
  const sign = o.sign ?? 'assertion';
  const signedAssertion = sign === 'assertion' || sign === 'both' ? signXml(assertion, o.keys, "//*[local-name(.)='Assertion']", "//*[local-name(.)='Assertion']/*[local-name(.)='Issuer']") : assertion;
  let xml = `<samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="_r${randomBytes(12).toString('hex')}" Version="2.0" IssueInstant="${iso(0)}" Destination="${o.acs}"${irt}><saml:Issuer>${issuer}</saml:Issuer><samlp:Status><samlp:StatusCode Value="urn:oasis:names:tc:SAML:2.0:status:Success"/></samlp:Status>${signedAssertion}</samlp:Response>`;
  if (sign === 'response' || sign === 'both') xml = signXml(xml, o.keys, "/*[local-name(.)='Response']", "/*[local-name(.)='Response']/*[local-name(.)='Issuer']");
  if (o.tamperNameId) xml = xml.replace(`>${xmlEsc(o.nameId)}</saml:NameID>`, `>${xmlEsc(o.tamperNameId)}</saml:NameID>`);
  return Buffer.from(xml, 'utf8').toString('base64');
}
