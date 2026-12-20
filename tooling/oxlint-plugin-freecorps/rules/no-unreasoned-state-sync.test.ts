import { describe, it } from "vite-plus/test";
import { RuleTester } from "vite-plus/lint/plugins-dev";
import rule from "./no-unreasoned-state-sync.mjs";

RuleTester.describe = describe;
RuleTester.it = it;

const tsx = (code: string) => ({ code, filename: "apps/console/src/example.tsx" });
const component = (effect: string) =>
  tsx(`function Example({ value, items }) {
    const [copy, update] = useState(value);
    const [open, setOpen] = useState(false);
    ${effect}
    return null;
  }`);

new RuleTester().run("no-unreasoned-state-sync", rule, {
  valid: [
    // Sincroniza com algo de fora do React: a assinatura e a limpeza dizem por quê.
    component(`useEffect(() => {
      const media = window.matchMedia("(min-width: 961px)");
      const onChange = () => setOpen(media.matches);
      media.addEventListener("change", onChange);
      return () => media.removeEventListener("change", onChange);
    }, []);`),
    // Lê o DOM antes de gravar: medir é sincronizar com o layout.
    component(`useLayoutEffect(() => {
      const rect = button.current.getBoundingClientRect();
      setOpen(rect.width > 0);
    }, []);`),
    // O motivo logo acima libera.
    component(`// sync: o valor vem do armazenamento local, lido só depois da hidratação
    useEffect(() => update(value), [value]);`),
  ],
  invalid: [
    { ...component(`useEffect(() => setOpen(false), [value]);`), errors: [{ messageId: "sync" }] },
    // Setter recebido por prop, pelo nome.
    {
      ...tsx(`function Child({ value, setSelected }) {
        React.useLayoutEffect(() => setSelected(value), [value]);
        return null;
      }`),
      errors: [{ messageId: "sync" }],
    },
    // Motivo curto não vale.
    {
      ...component(`// sync: curto
      useEffect(() => setOpen(false), [value]);`),
      errors: [{ messageId: "sync" }],
    },
  ],
});
