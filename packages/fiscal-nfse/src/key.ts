/**
 * Identificadores da NFS-e nacional como os leiautes os definem. O da produção restrita (NT 009)
 * admite o CNPJ alfanumérico (IN RFB 2.229/2024): letras maiúsculas nas 12 primeiras posições, os
 * dois dígitos verificadores continuam números. O numérico cabe nos dois. Quem lê aceita a união;
 * quem monta segue o leiaute da rota (`cnpjFitsLayout`).
 */
import { normalizeCnpj } from "@freecorps/fiscal-core";

/**
 * Chave de acesso (`TSIdNFSe` sem o `NFS`): município (7), ambiente gerador (1), tipo de inscrição
 * (1; 2 é CNPJ), inscrição (14), número (13), ano e mês (4), código (9) e DV (1). O leiaute 1.02
 * divide o código em série da DPS (5) e código alfanumérico (4). Letras só no CNPJ, posições 10 a
 * 21, e nesse código, posições 46 a 49. `nfseNationalKeyPattern` do contrato é a cópia que vai no
 * SDK.
 */
export const NFSE_KEY = /^[0-9]{8}(?:[0-9]{13}|2[0-9A-Z]{12})[0-9]{24}[0-9A-Z]{4}[0-9]$/;

/** Id da DPS (`TSIdDPS`): `DPS`, município (7), tipo (1), inscrição (14), série (5) e número (15). */
export const DPS_ID = /^DPS[0-9]{7}(?:[0-9]{13}|2[0-9A-Z]{12})[0-9]{22}$/;

/**
 * Se o texto de um elemento `CNPJ` é um CNPJ. O numérico segue conferido só pelo tamanho, como o
 * fisco o devolveu; o alfanumérico também pelos dígitos verificadores.
 */
export const isXmlCnpj = (value: string) =>
  /^\d{14}$/.test(value) || normalizeCnpj(value) === value;
