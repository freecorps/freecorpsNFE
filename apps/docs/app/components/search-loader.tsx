import type { SharedProps } from "fumadocs-ui/components/dialog/search";
import { type ComponentType, useEffect, useState } from "react";

// The search dialog and its engine are a chunk of their own (#1023): a reader who never searches
// does not download them. The pointer or the focus reaching a search button asks for it ahead, so
// the click finds it here; the shortcut asks for it on the spot. The dialog mounts already open
// and takes the focus itself.
let Loaded: ComponentType<SharedProps> | null = null;
const load = () => import("./search.tsx").then((module) => (Loaded = module.SearchDialog));

const searchButton = "[data-search], [data-search-full]";
export function useSearchAhead() {
  useEffect(() => {
    const ahead = ({ target }: Event) => {
      // A failure shows when the reader opens the search, which asks again.
      if (!Loaded && target instanceof Element && target.closest(searchButton))
        load().catch(() => undefined);
    };
    document.addEventListener("pointerover", ahead);
    document.addEventListener("focusin", ahead);
    return () => {
      document.removeEventListener("pointerover", ahead);
      document.removeEventListener("focusin", ahead);
    };
  }, []);
}

export function SearchDialog(props: SharedProps) {
  const { open, onOpenChange } = props;
  const [Dialog, setDialog] = useState(() => Loaded);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!open || Dialog) return;
    let current = true;
    load().then(
      (component) => current && setDialog(() => component),
      () => current && setFailed(true),
    );
    return () => {
      current = false;
      setFailed(false);
    };
  }, [open, Dialog]);
  // What the dialog does by itself, for the notice in its place: Escape closes it, and the focus
  // that was on its button goes back to where the reader was.
  useEffect(() => {
    if (!open || Dialog) return;
    const opener = document.activeElement;
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") onOpenChange(false);
    };
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("keydown", escape);
      if (document.activeElement === document.body && opener instanceof HTMLElement) opener.focus();
    };
  }, [open, Dialog, onOpenChange]);
  if (Dialog) return <Dialog {...props} />;
  if (!open) return null;
  return (
    <div className="search-wait" role={failed ? "alert" : "status"}>
      {failed ? "A busca não carregou. Recarregue a página e tente de novo." : "Abrindo a busca…"}
      <button type="button" onClick={() => onOpenChange(false)}>
        {failed ? "Fechar" : "Cancelar"}
      </button>
    </div>
  );
}
