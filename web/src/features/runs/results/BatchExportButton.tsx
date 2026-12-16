import { FileSpreadsheetIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";

import { useDownloadBatchExport } from "../detail/useRunDetail";

/** Downloads the batch's "Nguồn tìm được" file (duplicates merged across brand runs). */
export function BatchExportButton({ batchId, name, className }: { batchId: string; name?: string | null; className?: string }) {
  const download = useDownloadBatchExport();
  return (
    <Button type="button" variant="outline" className={className} disabled={download.isPending} onClick={() => download.mutate({ batchId, name })}>
      {download.isPending ? <Spinner /> : <FileSpreadsheetIcon aria-hidden />} Tải file tổng hợp của đợt
    </Button>
  );
}
