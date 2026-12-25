import { DownloadFeedback, useTicketDownload } from "../lib/product-components";
import { Button } from "../ui/button";

/** Downloads one preserved XML. The button keeps its name; the progress and the error follow it. */
export function NfeArtifactDownload({
  ticket,
  title,
  name,
}: {
  ticket: () => Promise<{ token: string }>;
  title: string;
  name: string;
}) {
  const download = useTicketDownload();
  const start = () => void download.start(ticket, { name, label: "XML" });
  return (
    <div className="fiscal-download">
      <Button
        icon="download"
        aria-label={`Baixar XML: ${title}`}
        disabled={download.busy}
        onClick={start}
      >
        Baixar XML
      </Button>
      <DownloadFeedback state={download.state} onRetry={start} />
    </div>
  );
}
