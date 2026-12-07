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
    // Mexe no DOM, não no estado.
    component(`useEffect(() => { if (open) ref.current?.focus(); }, [open]);`),
    // Lê o DOM antes de gravar: medir é sincronizar com o layout.
    component(`useLayoutEffect(() => {
      const rect = button.current.getBoundingClientRect();
      setOpen(rect.width > 0);
    }, []);`),
    // O motivo logo acima libera.
    component(`// sync: o valor vem do armazenamento local, lido só depois da hidratação
    useEffect(() => update(value), [value]);`),
    component(`// Comentário comum antes.
    // sync: espelha o tamanho da janela, que muda fora do React
    useEffect(() => {
      if (value) setOpen(true);
    }, [value]);`),
    // Efeito vazio ou só limpeza não grava estado.
    component(`useEffect(() => {}, []);`),
    component(`useEffect(() => () => setOpen(false), []);`),
    // Um timer começa com `set`, mas agenda; não grava estado.
    component(`useEffect(() => { setTimeout(tick, 1000); }, []);`),
    component(`useEffect(() => void setInterval(tick, 1000), []);`),
    component(`useEffect(() => setImmediate(tick), []);`),
    // Outra chamada no corpo (navegar, avisar o pai) é outra classe de efeito.
    component(`useEffect(() => { onChange(open); }, [open]);`),
  ],
  invalid: [
    { ...component(`useEffect(() => setOpen(false), [value]);`), errors: [{ messageId: "sync" }] },
    // O setter de useState com outro nome também conta.
    {
      ...component(`useEffect(() => { update(value); }, [value]);`),
      errors: [{ messageId: "sync" }],
    },
    {
      ...component(`useEffect(() => {
        if (value === undefined) return;
        if (items.length) setOpen(true);
        else update(value);
      }, [value, items]);`),
      errors: [{ messageId: "sync" }],
    },
    // Setter recebido por prop, pelo nome.
    {
      ...tsx(`function Child({ value, setSelected }) {
        React.useLayoutEffect(() => setSelected(value), [value]);
        return null;
      }`),
      errors: [{ messageId: "sync" }],
    },
    // Motivo curto, ausente da linha de cima ou adiado não vale.
    {
      ...component(`// sync: curto
      useEffect(() => setOpen(false), [value]);`),
      errors: [{ messageId: "sync" }],
    },
    {
      ...component(`// sync: TODO #166 virar cálculo no render
      useEffect(() => setOpen(false), [value]);`),
      errors: [{ messageId: "sync" }],
    },
    {
      ...component(`// sync: o valor vem do armazenamento local da página
      const other = 1;
      useEffect(() => setOpen(false), [value]);`),
      errors: [{ messageId: "sync" }],
    },
  ],
});
