import { describe, expect, it, vi } from "vite-plus/test";
import { api } from "./_generated/api";
import { person, usePlatformEnvironment } from "../../tests/helpers/platform";
import { annualCardSuite } from "../../tests/helpers/billingAnnualCard";
import {
  BILLING_ENVIRONMENT,
  useStripeKeys,
  fixture,
  type Fixture,
  code,
} from "../../tests/helpers/billing";

/**
 * The support rescinds a card annual term (ADR 0010, decision 9).
 * Synthetic Stripe from `tests/helpers/billing.ts`: nothing here reaches Stripe, test mode or live.
 */
usePlatformEnvironment(BILLING_ENVIRONMENT);
useStripeKeys();

describe("anual por cartão: a fatura vira termo (ADR 0010, decisão 9, e ADR 0012, fatia 2b)", () => {
  const { YEAR, annualCard, annualStart, annualRenewal, sync, terms, grants, runUntil, rescind } =
    annualCardSuite();
  describe("rescisão pelo suporte", () => {
    /** The 4th term month of a term of 10/10 at 12:00 ends on 10/02 at 12:00 UTC. */
    const FEB_10 = Date.UTC(2027, 1, 10, 12);
    const END = YEAR;
    async function cardTerm() {
      const f = await fixture();
      const sub = await annualCard(f);
      annualStart(f, sub.id);
      await sync(f);
      return { f, sub, term: (await terms(f))[0]! };
    }
    const account = (f: Fixture) => f.t.run((ctx) => ctx.db.query("billingAccounts").first());

    it("no 4º mês do termo devolve R$ 894, mantém o acesso até o fim desse mês, cancela a assinatura no Stripe e nenhuma cobrança anual vira termo", async () => {
      const { f, sub, term } = await cardTerm();
      vi.setSystemTime(Date.UTC(2027, 0, 15, 12));
      const result = await rescind(f, term._id);
      expect(result).toEqual([
        {
          termId: term._id,
          withdrawal: false,
          usedMonths: 4,
          refundCents: 89400,
          accessEndsAt: FEB_10,
        },
      ]);
      expect(await f.plan()).toMatchObject({ termId: term._id, endsAt: FEB_10 });
      // The server never refunds: the only Stripe write is the cancellation of the subscription.
      await runUntil(f, Date.now());
      expect(f.fake.sent(`/v1/subscriptions/${sub.id}`, "DELETE")).toHaveLength(1);
      expect(f.fake.state.calls.filter((call) => call.path.includes("refund"))).toEqual([]);
      expect(sub.status).toBe("canceled");
      // The reconciliation read it back: no subscription left to renew or to resume.
      expect((await account(f))!.subscription).toBeUndefined();
      // Repeating the rescission schedules nothing new.
      expect(await rescind(f, term._id)).toEqual(result);
      await runUntil(f, Date.now());
      expect(f.fake.sent(`/v1/subscriptions/${sub.id}`, "DELETE")).toHaveLength(1);
      // Owner closure works again; it no longer waits for support.
      expect(
        await code(
          (await person(f.t, f.organizationId, "owner")).mutation(api.organizationClosure.close, {
            organizationId: f.organizationId,
            confirmation: (await f.t.run((ctx) => ctx.db.get("organizations", f.organizationId)))!
              .slug,
          }),
        ),
      ).toBe("OK");
    });

    it("se a assinatura ainda cobrar, a renovação fica para uma pessoa e não é retomada", async () => {
      const { f, sub, term } = await cardTerm();
      vi.setSystemTime(Date.UTC(2027, 0, 15, 12));
      // Stripe does not answer: the cancellation is retried later.
      f.fake.state.failNext = 10;
      await rescind(f, term._id);
      await runUntil(f, Date.now());
      f.fake.state.failNext = 0;
      expect(sub.status).toBe("active");
      const owner = await person(f.t, f.organizationId, "owner");
      await owner.action(api.billing.changeRenewal, {
        organizationId: f.organizationId,
        change: "cancel",
      });
      expect(
        await code(
          owner.action(api.billing.changeRenewal, {
            organizationId: f.organizationId,
            change: "resume",
          }),
        ),
      ).toBe("ANNUAL_TERM_RESCINDED");
      f.fake.state.subscriptions[0]!.cancel_at_period_end = false;
      vi.setSystemTime(END + 3600_000);
      const renewal = f.fake.invoice(annualRenewal(sub.id, END));
      await sync(f);
      expect(await terms(f)).toHaveLength(1);
      expect((await grants(f)).find((row) => row.invoiceId === renewal.id)).toMatchObject({
        state: "blocked",
        code: "ANNUAL_TERM_RESCINDED",
      });
    });
  });
});
