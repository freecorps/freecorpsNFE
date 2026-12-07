import { Closing, Developers, Guarantees, Later, Paths } from "./build.tsx";
import { Pricing } from "./pricing.tsx";
import { Footer, GlowDefs, Header } from "./shell.tsx";
import { Chaos, Coverage, Demo, Documents, Hero, Pipeline } from "./story.tsx";

// The public home. Rendered to static HTML at build time (render.tsx); styles
// live in landing.css plus sections/*.css and figures/*.css, behaviour in
// client.ts. Without JavaScript the page reads in its lit end state.
// Order (#33): the result available today, a short demo, how it works, the models, why the
// platform starts with the XML, coverage and what each
// path needs, then the ways in (panel or API). What is not the first task (Stripe, the tax reform,
// the own installation) comes after, at a quieter scale, before the closing call.
export function HomePage() {
  return (
    <div className="landing" data-landing="">
      <GlowDefs />
      <Header />
      <main id="conteudo" tabIndex={-1}>
        <Hero />
        <Demo />
        <Pipeline />
        <Documents />
        <Chaos />
        <Coverage />
        <Paths />
        <Developers />
        <Guarantees />
        <Pricing />
        <Later />
        <Closing />
      </main>
      <Footer />
    </div>
  );
}
