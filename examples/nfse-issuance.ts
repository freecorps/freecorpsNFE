// SPDX-License-Identifier: MIT
/*
MIT License

Copyright (c) 2026 FREECORPS TECNOLOGIA DA INFORMACAO LTDA

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.
*/
import { writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { FreecorpsClient, FreecorpsError } from "@freecorps/freecorpsnfe-sdk";

// NFS-e issuance in the sandbox: the simulated transport answers without validity before the
// tax authority. The key needs `documents:issue` (and `documents:cancel` to cancel), granted to
// a declared company with an NFS-e profile. Never log credentials.
const required = (name: string) => {
  const value = process.env[name];
  if (!value) throw new Error(`Defina ${name}`);
  return value;
};
const baseUrl = required("FREECORPS_BASE_URL");
const apiKey = required("FREECORPS_API_KEY");
const client = new FreecorpsClient({ baseUrl, apiKey, environment: "sandbox" });
const companyId = required("FREECORPS_COMPANY_ID");
// One key per invoice intent: repeating the call with it never issues a second invoice.
const idempotencyKey = required("FREECORPS_IDEMPOTENCY_KEY");
// FREECORPS_DESCRIPTION replaces the service description. In the sandbox a marker in it picks the
// simulated outcome: "[simular:rejeicao]" is refused.
const description = process.env.FREECORPS_DESCRIPTION ?? "Serviço sintético de demonstração";
// FREECORPS_ACTIVITY_CODE picks an activity of the profile; without it, the first one is used.
// FREECORPS_MARKET=export issues an export to a synthetic taker abroad. The DPS XSD requires the
// whole foreign address: postal code, state, street, number and district (the region or "N/A"
// when the address has none).
const exporting = process.env.FREECORPS_MARKET === "export";
const national = {
  kind: "national" as const,
  document: "11444777000161",
  name: "Tomador Sintético Ltda",
  address: {
    municipalityCode: "3550308",
    postalCode: "01001000",
    street: "Praça da Sé",
    number: "100",
    district: "Sé",
  },
};
const foreign = {
  kind: "foreign" as const,
  // Exactly one of `nif` (the tax id in the taker's country) and `nifAbsence`, the reason for not
  // having it: 1 when the taker is exempt from the NIF, 2 when the NIF is not required.
  nifAbsence: 2,
  name: "Synthetic Buyer Inc.",
  address: {
    country: "US",
    city: "New York",
    postalCode: "10001",
    state: "NY",
    street: "Synthetic Avenue",
    number: "100",
    district: "N/A",
  },
};

// Ask first whether the company can issue in this environment, and with which activities. The
// first blocker is the error the request would answer; `fiscalValidity` is false in the sandbox.
// SDK 0.4.0 has it as the method `issuances.getReadiness`; this example runs on the
// 0.3.0 that npm serves, so it calls the route itself.
type Readiness = {
  ready: boolean;
  fiscalValidity: boolean;
  blockers: { code: string; cause: string; message: string }[];
  profile: {
    issRate: "always" | "when-withheld";
    activities: { code: string; label: string }[];
  } | null;
};
const answer = await fetch(
  `${baseUrl}/v1/issuance-readiness?companyId=${encodeURIComponent(companyId)}`,
  { headers: { Authorization: `Bearer ${apiKey}`, "X-Environment": "sandbox" } },
);
if (!answer.ok) throw new Error(`Prontidão recusada: HTTP ${answer.status}`);
const readiness = ((await answer.json()) as { data: Readiness }).data;
if (!readiness.ready || !readiness.profile)
  throw new Error(
    `A empresa ainda não emite: ${readiness.blockers.map((b) => `${b.code} (${b.cause}): ${b.message}`).join("; ")}`,
  );
const wanted = process.env.FREECORPS_ACTIVITY_CODE;
const activity = wanted
  ? readiness.profile.activities.find((item) => item.code.toUpperCase() === wanted.toUpperCase())
  : readiness.profile.activities[0];
if (!activity)
  throw new Error(
    wanted
      ? `Atividade ${wanted} fora do perfil de emissão`
      : "O perfil de emissão não tem atividades; cadastre uma no painel",
  );
// A provider in the Simples states the ISS rate only with withholding; the others always do.
const issRate = !exporting && readiness.profile.issRate === "always" ? { issRate: "2" } : {};

// The API refuses a competence after the issue month in Brasília. A UTC date is already in the
// next month from 21:00 in Brasília on the last day, so take the month in that time zone.
const brasiliaMonth = (now: Date) => {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
  }).formatToParts(now);
  const part = (type: "year" | "month") => parts.find((item) => item.type === type)?.value;
  return `${part("year")}-${part("month")}`;
};

let issuance;
try {
  issuance = (
    await client.call(
      "createIssuance",
      {
        path: {},
        query: {},
        body: {
          companyId,
          activityCode: activity.code,
          competence: brasiliaMonth(new Date()),
          issuerEmail: "fiscal@prestador.example",
          market: exporting ? "export" : "domestic",
          taker: exporting ? foreign : national,
          description,
          // Money is decimal text, never a number. An export is in the foreign currency, without
          // ISS rate: the platform converts it by PTAX.
          amount: exporting
            ? { currency: "USD", value: "100.00" }
            : { currency: "BRL", value: "150.00" },
          ...issRate,
          issWithheld: false,
        },
      },
      { idempotencyKey },
    )
  ).data.issuance;
} catch (error) {
  // No answer is not a refusal: the API may have accepted the request. The same key follows it.
  if (error instanceof FreecorpsError && ["NETWORK_ERROR", "TIMEOUT"].includes(error.code))
    throw new Error("A API não respondeu. Rode de novo com a mesma FREECORPS_IDEMPOTENCY_KEY.");
  if (error instanceof FreecorpsError)
    throw new Error(`Pedido recusado: ${error.code}${error.field ? ` em ${error.field}` : ""}`);
  throw error;
}

// Accepted is not authorized. Follow the persisted state (or the issuance.* webhooks).
const read = { path: { issuanceId: issuance.id }, query: { companyId }, body: {} };
for (let i = 0; issuance.state === "processing" && i < 30; i++) {
  await delay(2000);
  issuance = (await client.call("getIssuance", read)).data;
}
console.log(
  `Emissão ${issuance.id}: ${issuance.state}${issuance.code ? ` (${issuance.code})` : ""}`,
);
// Why the authority refused: the code above only says that it did.
for (const { code, message } of issuance.rejections)
  console.log(`Motivo: ${code ?? "sem código"} ${message}`);
if (issuance.state === "authorized") {
  // The XML is the invoice; the DANFSe is its printable PDF.
  for (const [kind, extension] of [
    ["nfse", "xml"],
    ["danfse", "pdf"],
  ] as const) {
    const artifact = issuance.artifacts.find((item) => item.kind === kind);
    if (!artifact) continue;
    const bytes = await client.downloadIssuanceArtifact({
      issuanceId: issuance.id,
      artifactId: artifact.id,
      companyId,
    });
    writeFileSync(`${kind}-${issuance.id}.${extension}`, bytes);
    console.log(`Salvo: ${kind}-${issuance.id}.${extension}`);
  }
}
