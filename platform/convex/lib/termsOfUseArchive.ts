/**
 * Every version of the terms of use, operator clause included, ever offered in the console
 * (#586): the SHA-256 of its archived text, `docs/termos/arquivo/<version>.md`, which is also the
 * text the console shows, and the day it entered the console (Brasília), which starts the notice
 * before it takes effect. A version stays here after a newer one replaces it: the organizations
 * that accepted it still name it. `apps/console/src/terms/terms-of-use.test.tsx` fails if a file and its
 * hash part ways.
 *
 * The first version entered the console on 01/11/2026 (#428); 1.1, on 02/11/2026, drops the
 * retired ABRASF NFS-e import from section 1 (#142); 1.2, on 04/11/2026, moves the paid plans and
 * their quotas to the subscription month and drops Pix from section 5A (ADR 0012); 1.3, on
 * 05/11/2026, says in sections 2 and 9 and in item 11 of the operator clause that a NF-e imported
 * into Sandbox keeps its fiscal validity and counts as Production for the guard (#169); 1.4, on
 * 09/11/2026, names GitHub instead of Blacksmith as the sub-processor that runs the jobs, in items 7
 * and 8 of the operator clause; 1.5, on 09/12/2026, keeps fiscal documents only while the
 * organization is active, blocks on an unpaid due date and closes on the 70th day, closes an idle
 * Free plan after notice, and drops the guard after closure (ADR 0014, #495); 1.6, on 11/12/2026,
 * describes the real NFS-e issuance in Production and the NFC-e and CT-e imports, and names the
 * security channel (#703); 1.7, on 12/12/2026, renames the free plan Sandbox, keeps it out of
 * Production and moves Production to the paid plans from the Essencial up (#708, #719); 1.8, on
 * 13/12/2026, lets an annual plan move up to any larger annual one, more than once, each undone back to the plan before it,
 * and says "painel" for the console and "projeto" for the integration (#724, #672, #736).
 * Publishing a new one adds the file,
 * its line here and the new current version, in the same change, and that change is deployed the
 * same day: `since` starts the 30 days of notice (docs/termos/README.md).
 */
export const TERMS_OF_USE_ARCHIVE: Readonly<Record<string, { sha256: string; since: string }>> = {
  "termos-de-uso-2026-11-01": {
    sha256: "9473250bf91250e3bb6091f01eb1f6e05b6e5259a440027bd7761b3de23e1e3b",
    since: "2026-11-01",
  },
  "termos-de-uso-2026-11-02": {
    sha256: "3d0ebb439785d879900f7822b6d7bfa2480737ea0acdf8824db6498f85ba5984",
    since: "2026-11-02",
  },
  "termos-de-uso-2026-11-04": {
    sha256: "41a617856f796a8d6219d04eb4a5260effc3eb59669d6146c483ca7f2f130748",
    since: "2026-11-04",
  },
  "termos-de-uso-2026-11-05": {
    sha256: "6454cb58aab5a4608b3971ca3d564ebc13132d4cf7aca1cca14ef638ca15f726",
    since: "2026-11-05",
  },
  "termos-de-uso-2026-11-09": {
    sha256: "5e724f85a52c0cdf3fcbfcdd29699c0e94f42007a70b0ea8ec355a67242ba64b",
    since: "2026-11-09",
  },
  "termos-de-uso-2026-12-09": {
    sha256: "946859d2724954bed57289e5db0f52a321c6611761c6acb6a37eaf8d8276fa33",
    since: "2026-12-09",
  },
  "termos-de-uso-2026-12-11": {
    sha256: "a680e7661b2a285395e8a4b478ccfa35e7bfdf442cac499b1f00cd38c911f9d0",
    since: "2026-12-11",
  },
  "termos-de-uso-2026-12-12": {
    sha256: "365ea6544329d6411fddfe27cbe9adaf307b924b05eaa955eaf008b2081ebdb9",
    since: "2026-12-12",
  },
  "termos-de-uso-2026-12-13": {
    sha256: "050d189c466904866819c1216b757a7e3dc6d48022d629deeb4f5c3031a81d5c",
    since: "2026-12-13",
  },
};
/** Version an owner accepts in the console, at the organization's creation and after each change. */
export const TERMS_OF_USE_VERSION: string | null = "termos-de-uso-2026-12-13";
