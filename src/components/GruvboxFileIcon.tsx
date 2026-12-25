import { useEffect, useState } from 'react';
import {
  documentIconUrl,
  folderBaseIconUrl,
  folderHasOpenIcon,
  getMaterialFileIconUrl,
  getMaterialFolderIconUrl,
} from '../lib/materialIcons';
import './GruvboxFileIcon.css';

interface FolderIconProps {
  folderName: string;
  isOpen?: boolean;
  size?: number;
  emblemSize?: number;
}

interface FileIconProps {
  fileName: string;
  size?: number;
}

export function GruvboxFolderIcon({ folderName, isOpen = false, size = 18 }: FolderIconProps) {
  const [iconUrl, setIconUrl] = useState(folderBaseIconUrl);
  const hasOpenVariant = isOpen && folderHasOpenIcon(folderName);

  useEffect(() => {
    let cancelled = false;
    void getMaterialFolderIconUrl(folderName, isOpen).then((url) => {
      if (!cancelled) setIconUrl(url);
    });
    return () => {
      cancelled = true;
    };
  }, [folderName, isOpen]);

  return (
    <img
      className={`material-theme-icon${isOpen && !hasOpenVariant ? ' material-theme-folder-icon--open-fallback' : ''}`}
      src={iconUrl}
      alt=""
      aria-hidden="true"
      width={size}
      height={size}
      draggable={false}
    />
  );
}

export function GruvboxFileIcon({ fileName, size = 15 }: FileIconProps) {
  const [iconUrl, setIconUrl] = useState(documentIconUrl);

  useEffect(() => {
    let cancelled = false;
    void getMaterialFileIconUrl(fileName).then((url) => {
      if (!cancelled) setIconUrl(url);
    });
    return () => {
      cancelled = true;
    };
  }, [fileName]);

  return (
    <img
      className="material-theme-icon"
      src={iconUrl}
      alt=""
      aria-hidden="true"
      width={size}
      height={size}
      draggable={false}
    />
  );
}
