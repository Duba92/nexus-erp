import { useEffect, useRef, useState } from 'react';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/src/components/ui/dialog';
import { Button, buttonVariants } from '@/src/components/ui/button';
import { Download, ExternalLink, Printer, FileText } from 'lucide-react';
import { type PdfExportPayload, triggerBlobDownload } from '@/src/lib/pdf';
import { cn } from '@/src/lib/utils';

interface PdfExportDialogProps {
  exportData: PdfExportPayload | null;
  onClose: () => void;
}

export function PdfExportDialog({ exportData, onClose }: PdfExportDialogProps) {
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const [serverUrls, setServerUrls] = useState<{ downloadUrl: string; inlineUrl: string } | null>(null);

  useEffect(() => {
    let cancelled = false;
    setServerUrls(null);

    if (!exportData) return;

    exportData.uploadPromise.then((urls) => {
      if (!cancelled && urls) {
        setServerUrls(urls);
      }
    });

    return () => {
      cancelled = true;
      if (exportData?.blobUrl) {
        setTimeout(() => URL.revokeObjectURL(exportData.blobUrl), 1000);
      }
    };
  }, [exportData]);

  const handlePrint = () => {
    try {
      const win = iframeRef.current?.contentWindow;
      if (win) {
        win.focus();
        win.print();
        return;
      }
    } catch {
      // Fallback to page print
    }
    window.print();
  };

  const downloadHref = serverUrls?.downloadUrl || exportData?.blobUrl || '#';
  const openTabHref = serverUrls?.inlineUrl || exportData?.blobUrl || '#';

  return (
    <Dialog open={Boolean(exportData)} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <FileText className="h-5 w-5 text-primary" />
            PDF Ready: {exportData?.filename}
          </DialogTitle>
          <DialogDescription>
            Your PDF has been generated. If your browser or preview window did not save it automatically, click Download PDF or Open in New Tab below.
          </DialogDescription>
        </DialogHeader>

        {exportData && (
          <div className="rounded-lg border bg-muted/40 overflow-hidden">
            <iframe
              ref={iframeRef}
              src={exportData.blobUrl}
              title={exportData.filename}
              className="w-full h-[52vh] bg-white"
            />
          </div>
        )}

        <DialogFooter className="flex-wrap gap-2 sm:justify-between">
          <div className="flex flex-wrap gap-2">
            <a
              href={downloadHref}
              download={exportData?.filename}
              onClick={(e) => {
                if (!serverUrls?.downloadUrl && exportData?.blobUrl) {
                  e.preventDefault();
                  triggerBlobDownload(exportData.blobUrl, exportData.filename);
                }
              }}
              className={cn(buttonVariants({ variant: 'default' }), 'gap-2')}
            >
              <Download className="h-4 w-4" />
              Download PDF
            </a>
            <a
              href={openTabHref}
              target="_blank"
              rel="noopener noreferrer"
              className={cn(buttonVariants({ variant: 'outline' }), 'gap-2')}
            >
              <ExternalLink className="h-4 w-4" />
              Open in New Tab
            </a>
            <Button type="button" variant="outline" onClick={handlePrint} className="gap-2">
              <Printer className="h-4 w-4" />
              Print
            </Button>
          </div>
          <Button type="button" variant="ghost" onClick={onClose}>
            Close
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
