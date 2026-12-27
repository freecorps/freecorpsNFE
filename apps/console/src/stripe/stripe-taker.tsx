import { useState, type FormEvent, type ReactNode } from "react";
import { useMutation } from "convex/react";
import type { FunctionArgs } from "convex/server";
import { api } from "../../../../platform/convex/_generated/api";
import {
  TAKER_COMPLEMENT_MAX,
  FOREIGN_DISTRICT_DEFAULT,
  splitStreet,
} from "../../../../platform/convex/lib/stripeAddress";
import { validEmail } from "../../../../platform/convex/lib/nfseProfileRules";
import type { Organization } from "../organizations/organizations";
import { Feedback } from "../projects/project-sections";
import { issuanceError, takerDocumentOf } from "../issuance/issuance-draft";
import { useAsyncAction } from "../lib/async-action";
import { errorCode, errorField } from "../lib/errors";
import { countryLabel } from "../lib/format";
import { MunicipalityName, MunicipalitySearch, type IssuanceScope } from "../issuance/municipality";
import { Button } from "../ui/button";
import {
  Checkbox,
  FormField,
  Input,
  Select,
  controlProps,
  invalidFields,
  useFieldErrors,
} from "../ui/form";
import { Card } from "../ui/layout";
import { stripeError, type Config, type Connection, type StripeEvent } from "./stripe-shared";

// Completing the taker of an event held for missing data, or correcting the one of a rejected
// NFS-e; it replaces what Stripe sent for this
// charge only.

export type Taker = FunctionArgs<typeof api.stripe.completeEvent>["taker"];

export type TakerDraft = {
  kind: "national" | "foreign";
  document: string;
  nif: string;
  nifAbsence: "" | "1" | "2";
  name: string;
  email: string;
  municipalityCode: string;
  country: string;
  city: string;
  state: string;
  postalCode: string;
  street: string;
  number: string;
  complement: string;
  district: string;
};
/** Prefill from what a person completed or the rejected NFS-e was sent with, or from Stripe. */
export function takerDraftOf(
  event: Pick<StripeEvent, "charge" | "taker">,
  market: Config["market"],
): TakerDraft {
  const t = event.taker;
  if (t)
    return t.kind === "national"
      ? {
          kind: "national",
          document: t.document,
          nif: "",
          nifAbsence: "",
          name: t.name,
          email: t.email ?? "",
          municipalityCode: t.address.municipalityCode,
          country: "BR",
          city: "",
          state: "",
          postalCode: t.address.postalCode,
          street: t.address.street,
          number: t.address.number,
          complement: t.address.complement ?? "",
          district: t.address.district,
        }
      : {
          kind: "foreign",
          document: "",
          nif: t.nif ?? "",
          nifAbsence: t.nifAbsence ? (String(t.nifAbsence) as "1" | "2") : "",
          name: t.name,
          email: t.email ?? "",
          municipalityCode: "",
          country: t.address.country,
          city: t.address.city,
          state: t.address.state ?? "",
          postalCode: t.address.postalCode ?? "",
          street: t.address.street ?? "",
          number: t.address.number ?? "",
          complement: t.address.complement ?? "",
          // The default is what the automatic request writes; the form shows it as blank.
          district:
            t.address.district === FOREIGN_DISTRICT_DEFAULT ? "" : (t.address.district ?? ""),
        };
  const c = event.charge?.customer;
  const country = c?.country ?? "";
  const kind =
    market === "domestic" ||
    (market === "both" && (country === "BR" || !country)) ||
    country === "BR"
      ? "national"
      : "foreign";
  // Without a number in the line, the person completes it; the automatic request writes "S/N".
  const { street, number } = splitStreet(c?.line1 ?? "", "");
  // Line 2 is the district in Brazil and the unit abroad (#744), as in the automatic request.
  const line2 = c?.line2 ?? "";
  return {
    kind,
    document: c?.taxIds.find((x) => x.type === "br_cpf" || x.type === "br_cnpj")?.value ?? "",
    nif: c?.taxIds.find((x) => !x.type.startsWith("br_"))?.value ?? "",
    nifAbsence: "",
    name: c?.name ?? "",
    email: c?.email ?? "",
    municipalityCode: "",
    country: kind === "national" ? "BR" : country,
    city: c?.city ?? "",
    state: c?.state ?? "",
    postalCode: c?.postalCode ?? "",
    street,
    number,
    complement: kind === "national" ? "" : line2,
    district: kind === "national" ? line2 : "",
  };
}
/**
 * Switches the draft between national and abroad. Line 2 of Stripe is the district in Brazil and
 * the complement abroad (#744): while it sits untouched where the other kind put it, it moves.
 */
export function withKind(d: TakerDraft, kind: TakerDraft["kind"], line2: string): TakerDraft {
  if (kind === d.kind) return d;
  const moved = line2 !== "";
  if (kind === "foreign" && moved && d.district === line2 && d.complement === "")
    return { ...d, kind, complement: line2, district: "" };
  if (kind === "national" && moved && d.complement === line2 && d.district === "")
    return { ...d, kind, complement: "", district: line2 };
  return { ...d, kind };
}
const clean = (value: string) => value.replace(/\s+/g, " ").trim();
export function takerOf(d: TakerDraft): Taker {
  const email = d.email.trim() ? { email: d.email.trim() } : {};
  const complement = clean(d.complement) ? { complement: clean(d.complement) } : {};
  if (d.kind === "national")
    return {
      kind: "national",
      document: takerDocumentOf(d.document),
      name: clean(d.name),
      ...email,
      address: {
        municipalityCode: d.municipalityCode.trim(),
        postalCode: d.postalCode.replace(/\D/g, ""),
        street: clean(d.street),
        number: clean(d.number),
        ...complement,
        district: clean(d.district),
      },
    };
  return {
    kind: "foreign",
    ...(d.nif.trim()
      ? { nif: clean(d.nif) }
      : { nifAbsence: Number(d.nifAbsence || "2") as 1 | 2 }),
    name: clean(d.name),
    ...email,
    address: {
      country: d.country.trim().toUpperCase(),
      city: clean(d.city),
      postalCode: clean(d.postalCode),
      state: clean(d.state),
      street: clean(d.street),
      number: clean(d.number),
      ...complement,
      // An address abroad without a district takes the default the DPS accepts (#744).
      district: clean(d.district) || FOREIGN_DISTRICT_DEFAULT,
    },
  };
}

/** What each field asks for, when the screen or the server refuses it. */
const fieldMessages: Partial<Record<keyof TakerDraft, string>> = {
  document: "Informe o CPF ou CNPJ do tomador.",
  nif: "Confira o NIF do tomador.",
  nifAbsence: "Escolha o motivo da ausência do NIF.",
  name: "Informe o nome do tomador.",
  email: "Confira o e-mail. Use o formato nome@empresa.com.br.",
  municipalityCode: "Informe o código IBGE do município, com sete dígitos.",
  country: "Informe o país com duas letras, como US.",
  city: "Informe a cidade.",
  state: "Informe o estado ou a província.",
  postalCode: "Informe o código postal.",
  street: "Informe o logradouro.",
  number: "Informe o número do endereço.",
  complement: "Confira o complemento.",
  district: "Informe o bairro.",
};

export function TakerForm({
  org,
  connection,
  event,
  close,
}: {
  org: Organization;
  connection: Connection;
  event: StripeEvent;
  close: () => void;
}) {
  const complete = useMutation(api.stripe.completeEvent);
  const [draft, setDraft] = useState(() => takerDraftOf(event, connection.config.market));
  const id = `stripe-taker-${event.id}`;
  // Only a rejected NFS-e opens the form after the request: sending makes another one.
  const correcting = event.state === "issued";
  const { busy, error, run } = useAsyncAction((failure) => {
    // `taker.address.city` → `city`: the draft names its fields as the request does.
    const [group, ...path] = errorField(failure).split(".");
    const key = path.at(-1) as keyof TakerDraft | undefined;
    const asked = key && messages[key];
    if (group !== "taker" || !asked) return fields.place(undefined, stripeError(failure));
    return fields.place(
      `${id}-${key}`,
      errorCode(failure) === "ISSUANCE_FIELD_INVALID" ? asked : issuanceError(failure).message,
    );
  });
  const fields = useFieldErrors(busy);
  // The municipality search reads only the company's reference tables; the environment is unused.
  const scope = {
    organizationId: org.id,
    companyId: connection.companyId,
    environment: "sandbox",
  } satisfies IssuanceScope;
  function set<K extends keyof TakerDraft>(key: K, value: TakerDraft[K]) {
    setDraft((current) => ({ ...current, [key]: value }));
  }
  const national = draft.kind === "national";
  const messages = national ? { ...fieldMessages, postalCode: "Informe o CEP." } : fieldMessages;
  // `maxLength` stops typing, not a line 2 prefilled from Stripe: say so before the server does.
  const complementError =
    clean(draft.complement).length > TAKER_COMPLEMENT_MAX
      ? `Encurte o complemento para até ${TAKER_COMPLEMENT_MAX} caracteres.`
      : undefined;
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const { email, ...required } = messages;
    const missing = invalidFields(
      e.currentTarget,
      Object.fromEntries(Object.entries(required).map(([key, text]) => [`${id}-${key}`, text])),
    );
    // The optional e-mail follows the server's rule, not the browser's.
    if (draft.email.trim() && !validEmail(draft.email.trim())) missing[`${id}-email`] = email!;
    if (complementError) missing[`${id}-complement`] = complementError;
    if (fields.refuse(missing)) return;
    await run(() => complete({ eventId: event.id, taker: takerOf(draft) }), { done: close });
  }
  const field = (
    key: keyof TakerDraft,
    label: string,
    extra: Record<string, unknown> = {},
    help?: ReactNode,
    error: string | undefined = fields.errors[`${id}-${key}`],
  ) => (
    <FormField id={`${id}-${key}`} label={label} help={help} error={error}>
      <Input
        {...controlProps(`${id}-${key}`, error, help)}
        value={draft[key]}
        onChange={(e) => set(key, e.target.value as never)}
        {...extra}
      />
    </FormField>
  );
  return (
    <Card
      title={correcting ? "Corrigir dados do tomador" : "Completar dados do tomador"}
      headingLevel={3}
      flat
    >
      <form className="ui-form" onSubmit={submit} aria-busy={busy} {...fields.props}>
        <p className="gestao-help">
          Os dados preenchidos aqui valem só para esta cobrança e substituem o que veio do Stripe.
          Para as próximas, corrija o cliente no Stripe.
          {correcting
            ? " A nota rejeitada fica no histórico, e o novo pedido usa outro número de DPS."
            : null}
        </p>
        <fieldset className="gestao-fieldset" disabled={busy}>
          <legend>Tomador</legend>
          <div className="gestao-choices">
            <Checkbox
              id={`${id}-abroad`}
              label="Tomador no exterior"
              checked={!national}
              onChange={(e) => {
                // Each kind asks for other fields.
                fields.refuse({});
                setDraft((current) =>
                  withKind(
                    current,
                    e.target.checked ? "foreign" : "national",
                    event.charge?.customer.line2 ?? "",
                  ),
                );
              }}
            />
          </div>
          <div className="gestao-grid gestao-grid--even">
            {national
              ? field("document", "CPF ou CNPJ", {
                  required: true,
                  // The alphanumeric CNPJ has letters: no numeric keyboard.
                  autoCapitalize: "characters",
                  maxLength: 18,
                })
              : field(
                  "nif",
                  "NIF (tax ID)",
                  { maxLength: 40 },
                  "Deixe em branco se o cliente não tem NIF.",
                )}
            {!national && !draft.nif.trim() ? (
              <FormField
                id={`${id}-nifAbsence`}
                label="Motivo da ausência do NIF"
                error={fields.errors[`${id}-nifAbsence`]}
              >
                <Select
                  {...fields.control(`${id}-nifAbsence`)}
                  required
                  value={draft.nifAbsence}
                  onChange={(e) => set("nifAbsence", e.target.value as TakerDraft["nifAbsence"])}
                >
                  <option value="">Escolha o motivo</option>
                  <option value="1">Dispensado do NIF</option>
                  <option value="2">Não exigência do NIF</option>
                </Select>
              </FormField>
            ) : null}
            {field("name", "Nome", { required: true, maxLength: 300 })}
            {field("email", "E-mail", { type: "email", maxLength: 80 })}
            {national ? (
              <div>
                {field(
                  "municipalityCode",
                  "Código IBGE do município",
                  { required: true, inputMode: "numeric", pattern: "\\d{7}", maxLength: 7 },
                  <MunicipalityName scope={scope} code={draft.municipalityCode} />,
                )}
                <MunicipalitySearch
                  scope={scope}
                  code={draft.municipalityCode}
                  onPick={(code) => {
                    set("municipalityCode", code);
                    fields.forget(`${id}-municipalityCode`);
                  }}
                />
              </div>
            ) : (
              <>
                {field(
                  "country",
                  "País (ISO, 2 letras)",
                  { required: true, pattern: "[A-Za-z]{2}", maxLength: 2 },
                  /^[a-z]{2}$/i.test(draft.country.trim())
                    ? countryLabel(draft.country.trim())
                    : "Como US, PT ou DE.",
                )}
                {field("city", "Cidade", { required: true, maxLength: 60 })}
                {field("state", "Estado ou província", { required: true, maxLength: 60 })}
              </>
            )}
            {field("postalCode", national ? "CEP" : "Código postal", {
              required: true,
              maxLength: national ? 9 : 11,
            })}
            {field("street", "Logradouro", { required: true, maxLength: 255 })}
            {field("number", "Número", { required: true, maxLength: 60 })}
            {field(
              "complement",
              "Complemento",
              { maxLength: TAKER_COMPLEMENT_MAX },
              undefined,
              complementError ?? fields.errors[`${id}-complement`],
            )}
            {national
              ? field("district", "Bairro", { required: true, maxLength: 60 })
              : field(
                  "district",
                  "Bairro ou região",
                  { maxLength: 60 },
                  `Deixe em branco se o endereço não tem bairro: a nota leva ${FOREIGN_DISTRICT_DEFAULT}.`,
                )}
          </div>
        </fieldset>
        <Feedback error={error} />
        <div className="ui-actions">
          <Button
            type="submit"
            variant="primary"
            loading={busy}
            loadingLabel={correcting ? "Enviando…" : "Liberando…"}
          >
            {correcting ? "Emitir de novo" : "Liberar a emissão"}
          </Button>
          <Button variant="ghost" onClick={close} disabled={busy}>
            Cancelar
          </Button>
        </div>
      </form>
    </Card>
  );
}
