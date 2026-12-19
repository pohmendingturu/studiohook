import { useEffect, useMemo, useRef, useState } from 'react';
import { Search } from 'lucide-react';

export interface PaletteAction {
  id: string;
  label: string;
  shortcut?: string;
  onExecute: () => void;
}

interface CommandPaletteProps {
  isOpen: boolean;
  actions: PaletteAction[];
  onClose: () => void;
}

export function CommandPalette({
  isOpen,
  actions,
  onClose,
}: CommandPaletteProps) {
  const [query, setQuery] = useState('');
  const [highlightedIndex, setHighlightedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);

  const filteredActions = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    if (!normalized) return actions;
    return actions.filter((action) =>
      action.label.toLowerCase().includes(normalized),
    );
  }, [actions, query]);

  useEffect(() => {
    if (!isOpen) return;
    setQuery('');
    setHighlightedIndex(0);
    inputRef.current?.focus();
  }, [isOpen]);

  if (!isOpen) return null;

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      onClose();
      return;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setHighlightedIndex((prev) =>
        filteredActions.length === 0 ? 0 : (prev + 1) % filteredActions.length,
      );
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      setHighlightedIndex((prev) =>
        filteredActions.length === 0
          ? 0
          : (prev - 1 + filteredActions.length) % filteredActions.length,
      );
      return;
    }
    if (event.key === 'Enter' && filteredActions[highlightedIndex]) {
      event.preventDefault();
      filteredActions[highlightedIndex].onExecute();
      onClose();
    }
  };

  return (
    <div
      className="palette-backdrop"
      onClick={onClose}
      onKeyDown={handleKeyDown}
      role="presentation"
    >
      <div
        className="rh-card palette-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Command Palette"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="palette-search-row">
          <Search size={16} />
          <input
            ref={inputRef}
            type="text"
            className="palette-input"
            placeholder="Ketik perintah StudioHook..."
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setHighlightedIndex(0);
            }}
          />
        </div>

        <div className="palette-list" role="listbox">
          {filteredActions.length === 0 ? (
            <div className="palette-item">Perintah tidak ditemukan.</div>
          ) : (
            filteredActions.map((action, index) => (
              <button
                key={action.id}
                type="button"
                role="option"
                aria-selected={index === highlightedIndex}
                className={`palette-item ${
                  index === highlightedIndex ? 'is-highlighted' : ''
                }`}
                onClick={() => {
                  action.onExecute();
                  onClose();
                }}
              >
                <span>{action.label}</span>
                {action.shortcut ? (
                  <span className="shortcut-badge">{action.shortcut}</span>
                ) : null}
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
}