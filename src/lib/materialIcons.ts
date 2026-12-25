import documentIconUrl from '../assets/material-icons/document.svg?url';
import folderBaseIconUrl from '../assets/material-icons/folder-base.svg?url';
import {
  materialFileExtensions,
  materialFileNames,
  materialFolderNames,
  materialLanguageIds,
} from './materialIconMap';

const iconLoaders = import.meta.glob<string>('../assets/material-icons/*.svg', {
  query: '?url',
  import: 'default',
});

const iconUrlCache = new Map<string, string>();
const iconUrlRequests = new Map<string, Promise<string>>();

function iconAssetPath(iconName: string): string {
  return `../assets/material-icons/${iconName}.svg`;
}

function resolveIconUrl(iconName: string, fallbackUrl: string): Promise<string> {
  const cached = iconUrlCache.get(iconName);
  if (cached) return Promise.resolve(cached);

  const request = iconUrlRequests.get(iconName);
  if (request) return request;

  const loader = iconLoaders[iconAssetPath(iconName)];
  if (!loader) return Promise.resolve(fallbackUrl);

  const pending = loader()
    .then((url) => {
      iconUrlCache.set(iconName, url);
      return url;
    })
    .catch(() => fallbackUrl)
    .finally(() => iconUrlRequests.delete(iconName));
  iconUrlRequests.set(iconName, pending);
  return pending;
}

function fileIconName(fileName: string, languageId?: string): string {
  const basename = fileName.split(/[\\/]/).pop()?.toLowerCase() ?? '';
  const exactName = materialFileNames[basename];
  if (exactName) return exactName;

  const parts = basename.split('.');
  for (let index = 1; index < parts.length; index += 1) {
    const extension = parts.slice(index).join('.');
    const mapped = materialFileExtensions[extension];
    if (mapped) return mapped;
  }

  const languageKey = languageId?.toLowerCase() || parts[parts.length - 1];
  return (languageKey && materialLanguageIds[languageKey]) || 'document';
}

function folderIconName(folderName: string, isOpen: boolean): { name: string; hasOpenVariant: boolean } {
  const baseName = materialFolderNames[folderName.toLowerCase()] || 'folder-base';
  const openName = `${baseName}-open`;
  const hasOpenVariant = isOpen && Object.prototype.hasOwnProperty.call(iconLoaders, iconAssetPath(openName));
  return { name: hasOpenVariant ? openName : baseName, hasOpenVariant };
}

export function getMaterialFileIconUrl(fileName: string, languageId?: string): Promise<string> {
  return resolveIconUrl(fileIconName(fileName, languageId), documentIconUrl);
}

export function getMaterialFolderIconUrl(folderName: string, isOpen: boolean): Promise<string> {
  const { name } = folderIconName(folderName, isOpen);
  return resolveIconUrl(name, folderBaseIconUrl);
}

export function folderHasOpenIcon(folderName: string): boolean {
  const baseName = materialFolderNames[folderName.toLowerCase()] || 'folder-base';
  return Object.prototype.hasOwnProperty.call(iconLoaders, iconAssetPath(`${baseName}-open`));
}

export { documentIconUrl, folderBaseIconUrl };
