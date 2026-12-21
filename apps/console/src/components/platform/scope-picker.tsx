'use client';

import { useMemo } from 'react';

import { scopeGroups } from '@/lib/scope-catalogue';

/**
 * The permission picker — grouped, explained, and in list form.
 *
 * One source for every "choose the scopes" screen in the platform: the
 * device-link approval, the device-code approval, and key creation. Each
 * permission is a row: a proper checkbox, the scope itself in monospace,
 * and the one line from the scope catalogue that says what it reaches.
 * Groups carry their own select-all; the header carries all/none.
 *
 * The component is self-contained: its own scoped styles (the `.spk-`
 * classes below) read the console's design tokens, so it looks right in
 * light and dark without the host page carrying any of the layout.
 */
export function ScopePicker({
  available,
  selected,
  onChange,
  title = 'Permissions',
  hint,
  showBulkActions = true,
}: {
  /** Every scope the caller may grant, in catalogue order. */
  available: string[];
  /** The currently chosen scopes. */
  selected: ReadonlySet<string>;
  /** Called with the next full selection. */
  onChange: (next: ReadonlySet<string>) => void;
  title?: string;
  hint?: string;
  showBulkActions?: boolean;
}) {
  const groups = useMemo(() => scopeGroups(available), [available]);
  const known = useMemo(() => new Set(available), [available]);
  const chosen = useMemo(
    () => Array.from(selected).filter((s) => known.has(s)).length,
    [selected, known],
  );

  const toggleScope = (scope: string) => {
    const next = new Set(selected);
    if (next.has(scope)) next.delete(scope);
    else next.add(scope);
    onChange(next);
  };

  const setGroup = (group: (typeof groups)[number], check: boolean) => {
    const next = new Set(selected);
    for (const entry of group.entries) {
      if (check) next.add(entry.scope);
      else next.delete(entry.scope);
    }
    onChange(next);
  };

  return (
    <div className="spk">
      <style>{spkStyles}</style>

      <div className="spk-head">
        <p className="spk-title">
          {title}
          {hint ? <span className="spk-hint">{hint}</span> : null}
        </p>
        {showBulkActions ? (
          <div className="spk-bulk">
            <button
              type="button"
              onClick={() => onChange(new Set(available))}
              disabled={chosen === available.length}
            >
              All
            </button>
            <button type="button" onClick={() => onChange(new Set())} disabled={chosen === 0}>
              None
            </button>
          </div>
        ) : null}
      </div>

      {available.length === 0 ? (
        <p className="spk-empty">No grantable scopes — the key reaches everything by default.</p>
      ) : (
        <>
          <p className="spk-count">
            {chosen} of {available.length} selected
          </p>
          <div className="spk-groups">
            {groups.map((group) => {
              const total = group.entries.length;
              const on = group.entries.filter((e) => selected.has(e.scope)).length;
              const allOn = on === total;
              const someOn = on > 0 && !allOn;
              return (
                <section key={group.group} className="spk-group">
                  <div className="spk-group-head">
                    <TriCheckbox
                      checked={allOn}
                      indeterminate={someOn}
                      onToggle={() => setGroup(group, !allOn)}
                      label={`Select all ${group.group.toLowerCase()}`}
                    />
                    <span className="spk-group-name">{group.group}</span>
                    <span className="spk-group-count">
                      {on}/{total}
                    </span>
                  </div>
                  <ul className="spk-items">
                    {group.entries.map((entry) => {
                      const on = selected.has(entry.scope);
                      return (
                        <li key={entry.scope} className={on ? 'spk-item spk-item-on' : 'spk-item'}>
                          <label className="spk-label">
                            <TriCheckbox
                              checked={on}
                              onToggle={() => toggleScope(entry.scope)}
                              label={entry.scope}
                            />
                            <span className="spk-copy">
                              <span className="spk-name">{entry.scope}</span>
                              <span className="spk-desc">{entry.description}</span>
                            </span>
                          </label>
                        </li>
                      );
                    })}
                  </ul>
                </section>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}

/**
 * The one checkbox: a native input, visually replaced by a drawn box so it
 * holds the platform's look in every browser and both themes. Tri-state for
 * the group heads; plain for the rows.
 */
function TriCheckbox({
  checked,
  indeterminate = false,
  onToggle,
  label,
  size = 16,
}: {
  checked: boolean;
  indeterminate?: boolean;
  onToggle: () => void;
  label: string;
  size?: number;
}) {
  const state = indeterminate ? 'indeterminate' : checked ? 'on' : 'off';
  return (
    <span className={`spk-boxwrap spk-boxwrap-${state}`}>
      <input
        type="checkbox"
        className="spk-input"
        checked={checked}
        ref={(el) => {
          if (el) el.indeterminate = indeterminate;
        }}
        onChange={onToggle}
        aria-label={label}
      />
      <span
        className="spk-box"
        style={{ width: size, height: size }}
        aria-hidden
      >
        {state === 'on' ? (
          <svg viewBox="0 0 12 12" width={size - 6} height={size - 6}>
            <path
              d="M2 6.5 L4.6 9 L10 3.2"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        ) : state === 'indeterminate' ? (
          <span className="spk-dash" />
        ) : null}
      </span>
    </span>
  );
}

/* Self-contained: the picker's own box, tokens and all. */
const spkStyles = `
.spk {
  --spk-mono: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 13px;
  color: var(--color-text);
  border: 1px solid var(--color-rail);
  border-radius: 10px;
  background: var(--color-surface);
  overflow: hidden;
}
.spk-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 12px;
  border-bottom: 1px solid var(--color-rail);
  background: var(--color-surface-2);
}
.spk-title { font-size: 12px; font-weight: 600; letter-spacing: 0.02em; margin: 0; }
.spk-hint { margin-left: 8px; font-weight: 400; font-size: 11px; color: var(--color-text-dim); }
.spk-bulk { display: flex; gap: 6px; }
.spk-bulk button {
  font-size: 11px;
  font-weight: 500;
  padding: 2px 10px;
  border-radius: 999px;
  border: 1px solid var(--color-rail);
  background: var(--color-surface);
  color: var(--color-text-muted);
  cursor: pointer;
  transition: border-color 0.12s, color 0.12s;
}
.spk-bulk button:hover:not(:disabled) { border-color: var(--color-accent); color: var(--color-accent); }
.spk-bulk button:disabled { opacity: 0.45; cursor: default; }
.spk-count {
  font-size: 11px;
  color: var(--color-text-dim);
  padding: 8px 12px 0;
  margin: 0;
  font-variant-numeric: tabular-nums;
}
.spk-empty { font-size: 12px; color: var(--color-text-dim); padding: 10px 12px; margin: 0; }
.spk-groups { padding: 6px 0; }
.spk-group { padding: 8px 0; }
.spk-group + .spk-group { border-top: 1px solid var(--color-rail); }
.spk-group-head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 12px 4px;
}
.spk-group-name {
  flex: 1;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--color-text-dim);
}
.spk-group-count {
  font-size: 11px;
  color: var(--color-text-dim);
  font-variant-numeric: tabular-nums;
}
.spk-items { list-style: none; margin: 0; padding: 0 12px; display: flex; flex-direction: column; gap: 2px; }
.spk-item { border-radius: 8px; transition: background 0.1s; }
.spk-item:hover { background: var(--color-surface-2); }
.spk-item-on { background: color-mix(in srgb, var(--color-accent) 7%, transparent); }
.spk-item-on:hover { background: color-mix(in srgb, var(--color-accent) 11%, transparent); }
.spk-label {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 7px 10px;
  cursor: pointer;
  border-radius: 8px;
}
.spk-copy { min-width: 0; padding-top: 1px; }
.spk-name {
  font-family: var(--spk-mono);
  font-size: 12px;
  font-weight: 500;
  color: var(--color-text);
}
.spk-item-on .spk-name { color: var(--color-accent); }
.spk-desc { display: block; font-size: 11px; line-height: 1.45; color: var(--color-text-dim); margin-top: 1px; }

/* The checkbox itself. */
.spk-boxwrap { position: relative; flex: none; display: inline-flex; }
.spk-input {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  margin: 0;
  opacity: 0;
  cursor: pointer;
}
.spk-box {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  border-radius: 5px;
  border: 1.5px solid var(--color-rail-light);
  background: var(--color-canvas);
  color: var(--color-surface);
  transition: background 0.12s, border-color 0.12s;
}
.spk-boxwrap-on .spk-box { background: var(--color-accent); border-color: var(--color-accent); }
.spk-boxwrap-indeterminate .spk-box { background: var(--color-surface); border-color: var(--color-accent); }
.spk-dash {
  width: 8px;
  height: 2px;
  border-radius: 1px;
  background: var(--color-accent);
}
.spk-input:focus-visible + .spk-box { box-shadow: var(--focus-ring); }
`;
