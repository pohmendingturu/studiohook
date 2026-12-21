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

const folderModules = import.meta.glob<string>(
  '../assets/icons/gruvbox/folders/folder-*.svg',
  { eager: true, import: 'default', query: '?url' },
);

const fileModules = import.meta.glob<string>(
  '../assets/icons/gruvbox/files/*.svg',
  { eager: true, import: 'default', query: '?url' },
);

function iconRegistry(modules: Record<string, string>, prefix = ''): Record<string, string> {
  return Object.fromEntries(
    Object.entries(modules).map(([path, url]) => {
      const file = path.split('/').pop()?.toLowerCase() ?? '';
      return [file.replace(/\.svg$/, '').replace(prefix, ''), url];
    }),
  );
}

const folderIcons = iconRegistry(folderModules, 'folder-');
const fileIcons = iconRegistry(fileModules);

const folderAliases: Record<string, string> = {
  styles: 'css',
  style: 'css',
  node_modules: 'node',
  assets: 'images',
  test: 'test',
  tests: 'test',
  __tests__: 'test',
  doc: 'docs',
  docs: 'docs',
};

const fileNameAliases: Record<string, string> = {
  'package.json': 'npm',
  'package-lock.json': 'npm',
  'pnpm-lock.yaml': 'pnpm',
  'yarn.lock': 'yarn',
  'tsconfig.json': 'tsconfig',
  'vite.config.ts': 'vite',
  'vite.config.js': 'vite',
  'cargo.toml': 'toml',
  'cargo.lock': 'lock',
  '.gitignore': 'git',
  '.gitattributes': 'git',
  '.gitmodules': 'git',
  '.env': 'document',
  'dockerfile': 'docker',
  'containerfile': 'docker',
  'agents.md': 'markdown',
  'makefile': 'makefile',
};

const extensionAliases: Record<string, string> = {
  ts: 'typescript',
  tsx: 'typescript',
  mts: 'typescript',
  cts: 'typescript',
  js: 'javascript',
  jsx: 'javascript',
  mjs: 'javascript',
  cjs: 'javascript',
  py: 'python',
  rs: 'rust',
  json: 'json',
  toml: 'toml',
  css: 'css',
  scss: 'css',
  less: 'css',
  html: 'html',
  htm: 'html',
  md: 'markdown',
  mdx: 'markdown',
  sh: 'bashly',
  bash: 'bashly',
  yaml: 'yaml',
  yml: 'yaml',
  lock: 'lock',
};

export function GruvboxFolderIcon({ folderName, isOpen = false }: FolderIconProps) {
  const name = folderName.toLowerCase();
  const iconName = folderAliases[name] ?? name;
  const stateName = `${iconName}-${isOpen ? 'open' : 'closed'}`;
  const iconUrl = folderIcons[stateName] ?? folderIcons[iconName] ?? folderIcons.other;

  if (!iconUrl) return null;

  return <img src={iconUrl} alt="" aria-hidden="true" width={18} height={18} />;
}

export function GruvboxFileIcon({ fileName, size = 15 }: FileIconProps) {
  const name = fileName.split(/[\\/]/).pop()?.toLowerCase() ?? '';
  const fullNameIcon = fileNameAliases[name] ?? name;
  const extension = name.includes('.') ? name.split('.').pop() ?? '' : '';
  const extensionIcon = extensionAliases[extension] ?? extension;
  const iconUrl = fileIcons[fullNameIcon] ?? fileIcons[extensionIcon] ?? fileIcons.document;

  if (!iconUrl) return null;

  return <img src={iconUrl} alt="" aria-hidden="true" width={size} height={size} />;
}
