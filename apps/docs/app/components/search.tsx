import { useStaticSearch } from "fumadocs-core/search/client";
import { useRef } from "react";
import {
  SearchDialog as Dialog,
  SearchDialogClose,
  SearchDialogContent,
  SearchDialogHeader,
  SearchDialogIcon,
  SearchDialogInput,
  SearchDialogList,
  SearchDialogOverlay,
  type SharedProps,
} from "fumadocs-ui/components/dialog/search";

// Static search: the index is a file built with the pages (/docs/search.json),
// fetched from the same origin on first use (connect-src 'self').
export function SearchDialog(props: SharedProps) {
  const search = useStaticSearch({ from: "/docs/search.json" });
  // The dialog has no trigger of its own, so Radix would leave the focus on the page's body when
  // it closes. It goes back to where the reader was, unless they left for a result.
  const opener = useRef<Element | null>(null);
  return (
    <Dialog {...search} {...props} onSelect={() => (opener.current = null)}>
      <SearchDialogOverlay />
      <SearchDialogContent
        onOpenAutoFocus={() => (opener.current = document.activeElement)}
        onCloseAutoFocus={() => {
          if (opener.current instanceof HTMLElement) opener.current.focus();
        }}
      >
        <SearchDialogHeader>
          <SearchDialogIcon />
          <SearchDialogInput />
          <SearchDialogClose />
        </SearchDialogHeader>
        <SearchDialogList />
      </SearchDialogContent>
    </Dialog>
  );
}
