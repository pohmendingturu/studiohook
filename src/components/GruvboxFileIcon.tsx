interface FolderIconProps {
  folderName: string;
  isOpen?: boolean;
  size?: number;
}

interface FileIconProps {
  fileName: string;
  size?: number;
}

function getFolderColor(folderName: string): string {
  const name = folderName.toLowerCase();
  if (name === 'components') return '#fabd2f';
  if (name === 'icons' || name === 'assets') return '#d3869b';
  return '#b8bb26';
}

export function GruvboxFolderIcon({
  folderName,
  isOpen = false,
  size = 15,
}: FolderIconProps) {
  const fill = getFolderColor(folderName);

  if (isOpen) {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 16 16"
        fill="none"
        aria-hidden="true"
        style={{ flexShrink: 0 }}
      >
        <path
          d="M1.5 3.5C1.5 2.95 1.95 2.5 2.5 2.5H6.2L7.6 4H13.5C14.05 4 14.5 4.45 14.5 5V6H3L1.5 12.5V3.5Z"
          fill={fill}
          fillOpacity="0.82"
        />
        <path
          d="M2.8 6.5H14.8L13.3 13C13.2 13.3 12.9 13.5 12.6 13.5H1.7L2.8 6.5Z"
          fill={fill}
        />
      </svg>
    );
  }

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      style={{ flexShrink: 0 }}
    >
      <path
        d="M1.5 3.5C1.5 2.95 1.95 2.5 2.5 2.5H6.3L7.7 4H13.5C14.05 4 14.5 4.45 14.5 5V12.5C14.5 13.05 14.05 13.5 13.5 13.5H2.5C1.95 13.5 1.5 13.05 1.5 12.5V3.5Z"
        fill={fill}
      />
    </svg>
  );
}

export function GruvboxFileIcon({ fileName, size = 15 }: FileIconProps) {
  const lower = fileName.toLowerCase();

  // React TSX / JSX — Gruvbox Aqua
  if (lower.endsWith('.tsx') || lower.endsWith('.jsx')) {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 16 16"
        fill="none"
        aria-hidden="true"
        style={{ flexShrink: 0 }}
      >
        <circle cx="8" cy="8" r="1.4" fill="#8ec07c" />
        <ellipse
          cx="8"
          cy="8"
          rx="6.2"
          ry="2.5"
          stroke="#8ec07c"
          strokeWidth="1.2"
        />
        <ellipse
          cx="8"
          cy="8"
          rx="6.2"
          ry="2.5"
          transform="rotate(60 8 8)"
          stroke="#8ec07c"
          strokeWidth="1.2"
        />
        <ellipse
          cx="8"
          cy="8"
          rx="6.2"
          ry="2.5"
          transform="rotate(120 8 8)"
          stroke="#8ec07c"
          strokeWidth="1.2"
        />
      </svg>
    );
  }

  // TypeScript — Gruvbox Blue
  if (
    lower.endsWith('.ts') ||
    lower.endsWith('.mts') ||
    lower.endsWith('.cts')
  ) {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 16 16"
        fill="none"
        aria-hidden="true"
        style={{ flexShrink: 0 }}
      >
        <rect x="2" y="2" width="12" height="12" rx="2" fill="#83a598" />
        <path
          d="M4.5 6.2H8.5M6.5 6.2V11.5M9.8 10.7C10.2 11.2 10.8 11.4 11.4 11.4C12.1 11.4 12.6 11 12.6 10.4C12.6 9.8 12.1 9.5 11.2 9.2C10.3 8.9 9.9 8.6 9.9 8C9.9 7.3 10.5 6.8 11.3 6.8C11.9 6.8 12.4 7 12.7 7.4"
          stroke="#1d2021"
          strokeWidth="1.3"
          strokeLinecap="round"
        />
      </svg>
    );
  }

  // JavaScript — Gruvbox Yellow
  if (
    lower.endsWith('.js') ||
    lower.endsWith('.mjs') ||
    lower.endsWith('.cjs')
  ) {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 16 16"
        fill="none"
        aria-hidden="true"
        style={{ flexShrink: 0 }}
      >
        <rect x="2" y="2" width="12" height="12" rx="2" fill="#fabd2f" />
        <path
          d="M7.2 6.2V10.1C7.2 11 6.6 11.5 5.8 11.5C5.2 11.5 4.8 11.2 4.5 10.8M9.5 10.7C9.9 11.2 10.5 11.4 11.1 11.4C11.8 11.4 12.3 11 12.3 10.4C12.3 9.8 11.8 9.5 10.9 9.2C10 8.9 9.6 8.6 9.6 8C9.6 7.3 10.2 6.8 11 6.8C11.6 6.8 12.1 7 12.4 7.4"
          stroke="#1d2021"
          strokeWidth="1.3"
          strokeLinecap="round"
        />
      </svg>
    );
  }

  // Rust — Gruvbox Warm Orange
  if (lower.endsWith('.rs')) {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 16 16"
        fill="none"
        aria-hidden="true"
        style={{ flexShrink: 0 }}
      >
        <circle cx="8" cy="8" r="5.5" stroke="#fe8019" strokeWidth="1.6" />
        <path
          d="M6.2 10.5V5.5H8.5C9.4 5.5 10 6 10 6.8C10 7.6 9.4 8.1 8.5 8.1H6.2M8.4 8.1L10.2 10.5"
          stroke="#fe8019"
          strokeWidth="1.4"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }

  // Python — Gruvbox Blue & Yellow
  if (lower.endsWith('.py') || lower.endsWith('.pyi')) {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 16 16"
        fill="none"
        aria-hidden="true"
        style={{ flexShrink: 0 }}
      >
        <path
          d="M8 2.2C5.6 2.2 5.7 3.3 5.7 3.3V5H8.2V5.7H4.4C4.4 5.7 2.5 5.5 2.5 8C2.5 10.5 4.2 10.4 4.2 10.4H5.2V9.1C5.2 9.1 5.1 7.6 6.7 7.6H9.2C9.2 7.6 10.5 7.6 10.5 6.3V3.7C10.5 3.7 10.7 2.2 8 2.2Z"
          fill="#83a598"
        />
        <path
          d="M8 13.8C10.4 13.8 10.3 12.7 10.3 12.7V11H7.8V10.3H11.6C11.6 10.3 13.5 10.5 13.5 8C13.5 5.5 11.8 5.6 11.8 5.6H10.8V6.9C10.8 6.9 10.9 8.4 9.3 8.4H6.8C6.8 8.4 5.5 8.4 5.5 9.7V12.3C5.5 12.3 5.3 13.8 8 13.8Z"
          fill="#fabd2f"
        />
      </svg>
    );
  }

  // Go — Gruvbox Aqua
  if (lower.endsWith('.go')) {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 16 16"
        fill="none"
        aria-hidden="true"
        style={{ flexShrink: 0 }}
      >
        <path
          d="M7.2 6.2C6.8 5.6 6.1 5.3 5.2 5.3C3.6 5.3 2.5 6.4 2.5 8C2.5 9.6 3.6 10.7 5.2 10.7C6.6 10.7 7.4 9.8 7.5 8.5H5.5"
          stroke="#8ec07c"
          strokeWidth="1.4"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <circle cx="11.2" cy="8" r="2.6" stroke="#8ec07c" strokeWidth="1.4" />
      </svg>
    );
  }

  // C / C++ / Headers — Gruvbox Blue
  if (
    lower.endsWith('.c') ||
    lower.endsWith('.h') ||
    lower.endsWith('.cpp') ||
    lower.endsWith('.cc') ||
    lower.endsWith('.cxx') ||
    lower.endsWith('.hpp') ||
    lower.endsWith('.hh') ||
    lower.endsWith('.hxx')
  ) {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 16 16"
        fill="none"
        aria-hidden="true"
        style={{ flexShrink: 0 }}
      >
        <path
          d="M8 1.8L13.4 4.9V11.1L8 14.2L2.6 11.1V4.9L8 1.8Z"
          stroke="#83a598"
          strokeWidth="1.3"
          strokeLinejoin="round"
        />
        <path
          d="M9.6 6.2C9.2 5.8 8.7 5.6 8 5.6C6.7 5.6 5.8 6.6 5.8 8C5.8 9.4 6.7 10.4 8 10.4C8.7 10.4 9.2 10.2 9.6 9.8"
          stroke="#83a598"
          strokeWidth="1.4"
          strokeLinecap="round"
        />
      </svg>
    );
  }

  // Zig — Gruvbox Warm Orange
  if (lower.endsWith('.zig')) {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 16 16"
        fill="none"
        aria-hidden="true"
        style={{ flexShrink: 0 }}
      >
        <path
          d="M2.5 5H10.5L5.5 11H13.5"
          stroke="#fe8019"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }

  // HTML / XML / SVG — Gruvbox Orange
  if (
    lower.endsWith('.html') ||
    lower.endsWith('.htm') ||
    lower.endsWith('.xml') ||
    lower.endsWith('.svg')
  ) {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 16 16"
        fill="none"
        aria-hidden="true"
        style={{ flexShrink: 0 }}
      >
        <path
          d="M5.6 4.8L2.5 8L5.6 11.2M10.4 4.8L13.5 8L10.4 11.2M8.9 3.6L7.1 12.4"
          stroke="#fe8019"
          strokeWidth="1.4"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }

  // CSS / SCSS / Sass / Less — Gruvbox Blue
  if (
    lower.endsWith('.css') ||
    lower.endsWith('.scss') ||
    lower.endsWith('.sass') ||
    lower.endsWith('.less')
  ) {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 16 16"
        fill="none"
        aria-hidden="true"
        style={{ flexShrink: 0 }}
      >
        <rect x="2" y="2" width="12" height="12" rx="2" fill="#458588" />
        <path
          d="M5.5 6.2H11M5 9.8H10.5M6.8 4.5L5.8 11.5M10.2 4.5L9.2 11.5"
          stroke="#fbf1c7"
          strokeWidth="1.25"
          strokeLinecap="round"
        />
      </svg>
    );
  }

  // JSON / JSONC — Gruvbox Yellow
  if (lower.endsWith('.json') || lower.endsWith('.jsonc')) {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 16 16"
        fill="none"
        aria-hidden="true"
        style={{ flexShrink: 0 }}
      >
        <path
          d="M5.8 3.2C4.7 3.2 4.3 3.8 4.3 4.8V6.6C4.3 7.3 3.8 7.8 3.2 8C3.8 8.2 4.3 8.7 4.3 9.4V11.2C4.3 12.2 4.7 12.8 5.8 12.8"
          stroke="#fabd2f"
          strokeWidth="1.5"
          strokeLinecap="round"
        />
        <path
          d="M10.2 3.2C11.3 3.2 11.7 3.8 11.7 4.8V6.6C11.7 7.3 12.2 7.8 12.8 8C12.2 8.2 11.7 8.7 11.7 9.4V11.2C11.7 12.2 11.3 12.8 10.2 12.8"
          stroke="#fabd2f"
          strokeWidth="1.5"
          strokeLinecap="round"
        />
      </svg>
    );
  }

  // YAML — Gruvbox Purple
  if (lower.endsWith('.yaml') || lower.endsWith('.yml')) {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 16 16"
        fill="none"
        aria-hidden="true"
        style={{ flexShrink: 0 }}
      >
        <path
          d="M3.2 4H6.5M3.2 8H8.5M6.2 12H12.8"
          stroke="#d3869b"
          strokeWidth="1.5"
          strokeLinecap="round"
        />
        <circle cx="11.2" cy="4" r="1.2" fill="#d3869b" />
        <circle cx="11.8" cy="8" r="1.2" fill="#d3869b" />
      </svg>
    );
  }

  // TOML / Cargo.lock — Gruvbox Red
  if (lower.endsWith('.toml') || lower === 'cargo.lock') {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 16 16"
        fill="none"
        aria-hidden="true"
        style={{ flexShrink: 0 }}
      >
        <rect x="2.2" y="2.2" width="11.6" height="11.6" rx="2" fill="#cc241d" />
        <path
          d="M5.2 5.4H10.8M8 5.4V11"
          stroke="#fbf1c7"
          strokeWidth="1.5"
          strokeLinecap="round"
        />
      </svg>
    );
  }

  // Shell / Bash — Gruvbox Green
  if (
    lower.endsWith('.sh') ||
    lower.endsWith('.bash') ||
    lower.endsWith('.zsh') ||
    lower.endsWith('.fish') ||
    lower.endsWith('.ksh') ||
    lower === '.bashrc' ||
    lower === '.bash_profile' ||
    lower === '.zshrc' ||
    lower === '.profile'
  ) {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 16 16"
        fill="none"
        aria-hidden="true"
        style={{ flexShrink: 0 }}
      >
        <rect
          x="2"
          y="3"
          width="12"
          height="10"
          rx="1.8"
          stroke="#b8bb26"
          strokeWidth="1.35"
        />
        <path
          d="M4.6 6.1L6.9 8L4.6 9.9M8 10.2H11.2"
          stroke="#b8bb26"
          strokeWidth="1.35"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }

  // SQL — Gruvbox Aqua
  if (lower.endsWith('.sql')) {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 16 16"
        fill="none"
        aria-hidden="true"
        style={{ flexShrink: 0 }}
      >
        <ellipse cx="8" cy="4.2" rx="4.5" ry="1.8" stroke="#8ec07c" strokeWidth="1.3" />
        <path
          d="M3.5 4.2V11.8C3.5 12.8 5.5 13.6 8 13.6C10.5 13.6 12.5 12.8 12.5 11.8V4.2M3.5 8C3.5 9 5.5 9.8 8 9.8C10.5 9.8 12.5 9 12.5 8"
          stroke="#8ec07c"
          strokeWidth="1.3"
        />
      </svg>
    );
  }

  // Lua — Gruvbox Blue
  if (lower.endsWith('.lua')) {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 16 16"
        fill="none"
        aria-hidden="true"
        style={{ flexShrink: 0 }}
      >
        <circle cx="7.4" cy="8.6" r="4.8" fill="#458588" />
        <circle cx="9.6" cy="6.4" r="1.3" fill="#fbf1c7" />
        <circle cx="12.8" cy="3.2" r="1.3" fill="#83a598" />
      </svg>
    );
  }

  // Dockerfile / Containerfile — Gruvbox Blue
  if (
    lower === 'dockerfile' ||
    lower === 'containerfile' ||
    lower.endsWith('.dockerfile')
  ) {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 16 16"
        fill="none"
        aria-hidden="true"
        style={{ flexShrink: 0 }}
      >
        <rect x="2.5" y="7.5" width="3" height="2.4" fill="#83a598" />
        <rect x="6.2" y="7.5" width="3" height="2.4" fill="#83a598" />
        <rect x="9.9" y="7.5" width="3" height="2.4" fill="#83a598" />
        <rect x="6.2" y="4.5" width="3" height="2.4" fill="#83a598" />
        <path
          d="M2 10.8H14C13.5 12.6 11.5 13.4 8 13.4C4.5 13.4 2.5 12.6 2 10.8Z"
          fill="#458588"
        />
      </svg>
    );
  }

  // Git config files — Gruvbox Red
  if (
    lower === '.gitignore' ||
    lower === '.gitattributes' ||
    lower === '.gitmodules'
  ) {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 16 16"
        fill="none"
        aria-hidden="true"
        style={{ flexShrink: 0 }}
      >
        <path
          d="M8 1.8L14.2 8L8 14.2L1.8 8L8 1.8Z"
          stroke="#fb4934"
          strokeWidth="1.35"
          strokeLinejoin="round"
        />
        <circle cx="8" cy="5.6" r="1" fill="#fb4934" />
        <circle cx="8" cy="10.4" r="1" fill="#fb4934" />
        <path d="M8 6.6V9.4" stroke="#fb4934" strokeWidth="1.2" />
      </svg>
    );
  }

  // Vue — Gruvbox Green
  if (lower.endsWith('.vue')) {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 16 16"
        fill="none"
        aria-hidden="true"
        style={{ flexShrink: 0 }}
      >
        <path
          d="M2.2 3.2H4.7L8 9L11.3 3.2H13.8L8 13.2L2.2 3.2Z"
          fill="#b8bb26"
        />
        <path d="M5.2 3.2H6.9L8 5.2L9.1 3.2H10.8L8 8.2L5.2 3.2Z" fill="#458588" />
      </svg>
    );
  }

  // Svelte — Gruvbox Orange
  if (lower.endsWith('.svelte')) {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 16 16"
        fill="none"
        aria-hidden="true"
        style={{ flexShrink: 0 }}
      >
        <path
          d="M10.4 3.1C9.1 2.2 7.2 2.5 6.3 3.8L4.7 6.1C4 7.1 4.1 8.3 4.8 9.2C4.5 10.3 4.8 11.6 5.8 12.3C7.1 13.2 9 12.9 9.9 11.6L11.5 9.3C12.2 8.3 12.1 7.1 11.4 6.2C11.7 5.1 11.4 3.8 10.4 3.1Z"
          stroke="#fe8019"
          strokeWidth="1.4"
        />
      </svg>
    );
  }

  // Markdown — Gruvbox Green
  if (lower.endsWith('.md') || lower.endsWith('.markdown')) {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 16 16"
        fill="none"
        aria-hidden="true"
        style={{ flexShrink: 0 }}
      >
        <rect
          x="2"
          y="3"
          width="12"
          height="10"
          rx="1.8"
          stroke="#b8bb26"
          strokeWidth="1.4"
        />
        <path
          d="M4.5 10.2V5.8L6.5 8.2L8.5 5.8V10.2M11.2 5.8V10.2M10 8.9L11.2 10.2L12.4 8.9"
          stroke="#b8bb26"
          strokeWidth="1.3"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }

  // Default File — Gruvbox Cream
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      style={{ flexShrink: 0 }}
    >
      <path
        d="M3.5 2.2H9.6L12.5 5.1V13.8H3.5V2.2Z"
        stroke="#ebdbb2"
        strokeWidth="1.3"
        strokeLinejoin="round"
      />
      <path d="M9.4 2.2V5.3H12.5" stroke="#ebdbb2" strokeWidth="1.3" />
    </svg>
  );
}