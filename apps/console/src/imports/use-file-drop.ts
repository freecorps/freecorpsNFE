import { useEffect, useState, type DragEvent } from "react";

const carriesFiles = (data: DataTransfer | null) => !!data?.types.includes("Files");

/**
 * The props of a page's drop area, highlighted while it can take the file over it. A file dropped
 * anywhere else on the page is ignored, where the browser would open it in place of the Painel.
 * Dragged text keeps the browser's behavior, so it still goes into a text field.
 */
export function useFileDrop(blocked: boolean, onFiles: (files: File[]) => void) {
  const [dragging, setDragging] = useState(false);
  useEffect(() => {
    const stop = (event: globalThis.DragEvent) => {
      if (carriesFiles(event.dataTransfer)) event.preventDefault();
    };
    window.addEventListener("dragover", stop);
    window.addEventListener("drop", stop);
    return () => {
      window.removeEventListener("dragover", stop);
      window.removeEventListener("drop", stop);
    };
  }, []);
  return {
    "data-dragging": (dragging && !blocked) || undefined,
    onDragOver(event: DragEvent<HTMLElement>) {
      event.preventDefault();
      if (carriesFiles(event.dataTransfer)) setDragging(true);
    },
    onDragLeave(event: DragEvent<HTMLElement>) {
      // Moving between the area's own children is not leaving it.
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
    },
    onDrop(event: DragEvent<HTMLElement>) {
      event.preventDefault();
      setDragging(false);
      onFiles(Array.from(event.dataTransfer.files));
    },
  };
}
