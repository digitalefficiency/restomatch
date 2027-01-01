'use client';

import { Download, X, ZoomIn, ZoomOut } from 'lucide-react';
import { Button, IconButton } from '@/lib/components/Button';
import { useT } from '@/lib/i18n/client';
import { showcase } from '@/lib/i18n/messages/showcase';

/** Zoom, download and close: the same row in both document viewers of the demo. */
export function ViewerTools({
  zoom,
  onZoomIn,
  onZoomOut,
  downloadTitle,
  onClose,
}: {
  zoom: number;
  onZoomIn: () => void;
  onZoomOut: () => void;
  downloadTitle: string;
  onClose: () => void;
}) {
  const t = useT(showcase);
  return (
    <div className="flex shrink-0 items-center gap-1">
      <IconButton label={t('common.zoomOut')} onClick={onZoomOut} icon={<ZoomOut className="h-4 w-4" aria-hidden="true" />} />
      <span className="num w-11 text-center text-body-sm text-fg-secondary">{Math.round(zoom * 100)}%</span>
      <IconButton label={t('common.zoomIn')} onClick={onZoomIn} icon={<ZoomIn className="h-4 w-4" aria-hidden="true" />} />
      <Button
        type="button"
        variant="secondary"
        size="sm"
        className="mx-1"
        title={downloadTitle}
        icon={<Download className="h-4 w-4" aria-hidden="true" />}
      >
        {t('common.download')}
      </Button>
      <IconButton label={t('common.close')} onClick={onClose} icon={<X className="h-4 w-4" aria-hidden="true" />} />
    </div>
  );
}
