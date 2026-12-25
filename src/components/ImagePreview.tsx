import { useMemo, useState } from 'react';
import './ImagePreview.css';

export interface ImagePreviewProps {
  svgContent?: string;
  mimeType?: string;
  base64?: string;
  sizeBytes?: number;
  fileName: string;
}

function formatBytes(bytes: number | undefined): string {
  if (bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return 'Ukuran tidak tersedia';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export default function ImagePreview({
  svgContent,
  mimeType,
  base64,
  sizeBytes,
  fileName,
}: ImagePreviewProps) {
  const [zoom, setZoom] = useState(1);
  const [fitToView, setFitToView] = useState(true);
  const [dimensions, setDimensions] = useState<{ width: number; height: number } | null>(null);
  const src = useMemo(() => {
    if (svgContent !== undefined) {
      return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgContent)}`;
    }
    if (mimeType && base64 !== undefined) return `data:${mimeType};base64,${base64}`;
    return '';
  }, [base64, mimeType, svgContent]);

  const adjustZoom = (amount: number) => {
    setFitToView(false);
    setZoom((current) => Math.min(8, Math.max(0.1, Math.round((current + amount) * 100) / 100)));
  };

  return (
    <section className="image-preview" aria-label={`Pratinjau gambar ${fileName}`}>
      <div className="image-preview-toolbar" role="toolbar" aria-label="Kontrol pratinjau gambar">
        <div className="image-preview-zoom">
          <button type="button" className="image-preview-control" onClick={() => adjustZoom(-0.1)} aria-label="Perkecil gambar" title="Perkecil">
            −
          </button>
          <button
            type="button"
            className="image-preview-control image-preview-zoom-value"
            onClick={() => {
              setFitToView((current) => !current);
              setZoom(1);
            }}
            aria-label={fitToView ? 'Gambar disesuaikan ke area' : 'Atur zoom ke 100 persen'}
            title="Sesuaikan ke area"
          >
            {fitToView ? 'Pas' : `${Math.round(zoom * 100)}%`}
          </button>
          <button type="button" className="image-preview-control" onClick={() => adjustZoom(0.1)} aria-label="Perbesar gambar" title="Perbesar">
            +
          </button>
        </div>
        <div className="image-preview-metadata" aria-live="polite">
          <span className="image-preview-numeric">
            {dimensions ? `${dimensions.width} × ${dimensions.height}` : 'Memuat dimensi'}
          </span>
          <span>{formatBytes(sizeBytes ?? (svgContent === undefined ? undefined : new Blob([svgContent]).size))}</span>
        </div>
      </div>
      <div className="image-preview-stage">
        {src ? (
          <img
            className={`image-preview-image${fitToView ? ' is-fit' : ''}`}
            src={src}
            alt={`Pratinjau ${fileName}`}
            draggable={false}
            style={fitToView || !dimensions ? undefined : {
              width: `${dimensions.width * zoom}px`,
              height: `${dimensions.height * zoom}px`,
            }}
            onLoad={(event) => setDimensions({
              width: event.currentTarget.naturalWidth,
              height: event.currentTarget.naturalHeight,
            })}
            onError={() => setDimensions(null)}
          />
        ) : (
          <p className="image-preview-error" role="status">Gambar tidak dapat dimuat.</p>
        )}
      </div>
    </section>
  );
}
