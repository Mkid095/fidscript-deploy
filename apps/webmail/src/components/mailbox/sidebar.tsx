'use client';

import { useState, type ComponentType, type FormEvent, type ReactNode } from 'react';
import Image from 'next/image';
import {
  Archive,
  Check,
  ChevronsDownUp,
  ChevronsUpDown,
  FileText,
  Folder,
  FolderPlus,
  Inbox,
  LayoutTemplate,
  MailWarning,
  Pencil,
  PanelLeftClose,
  PanelLeftOpen,
  PenSquare,
  Send,
  Settings,
  Star,
  Trash2,
  Users,
  X,
} from 'lucide-react';

import { ConfirmDialog } from '@/components/mail/confirm-dialog';
import { Button } from '@/components/mail/button';
import { cn } from '@/components/mail/cn';

import { customFolders, findSystemMailbox } from '@/lib/mailbox/folders';
import { FOLDER_COLORS } from '@/lib/mailbox/colors';
import type { WorkspacePage } from '@/lib/mailbox/types';
import type { Mailbox } from '@/lib/mailbox/types';

interface SidebarProps {
  openMobile: boolean;
  onCloseMobile: () => void;
  activeFolder: string;
  onOpenFolder: (slug: string) => void;
  onOpenCompose: () => void;
  activePage: WorkspacePage | null;
  onOpenPage: (page: WorkspacePage) => void;
  mailboxes: Mailbox[];
  /** The app-side paint per custom mailbox id (hex). */
  colorFor: Record<string, string>;
  onCreateFolder: (name: string, color: string) => Promise<void>;
  onRenameFolder: (id: string, name: string) => Promise<void>;
  onDestroyFolder: (id: string) => Promise<void>;
}

/** The Workspace rows: the account's pages, in-app. */
const workspaceItems: Array<{
  page: WorkspacePage;
  label: string;
  icon: ComponentType<{ className?: string }>;
}> = [
  { page: 'settings', label: 'Settings', icon: Settings },
  { page: 'templates', label: 'Templates', icon: LayoutTemplate },
  { page: 'contacts', label: 'Contacts', icon: Users },
];

const COLLAPSED_KEY = 'fidscript_mail_sidebar_collapsed';

interface NavRow {
  key: string;
  label: string;
  icon: ComponentType<{ className?: string }>;
  /** The count the row carries, when it has one. */
  count: number;
  /** The count is the Inbox's unread — it earns the accent. */
  emphasize?: boolean;
  /** The row exists in this account (Archive does not, by default). */
  visible?: boolean;
}

/**
 * The rail: the brand, the compose button, the account's folders.
 *
 * The reference design's structure: a compact brand bar, one prominent
 * compose control, and the navigation in named groups — Primary, the
 * collapsed "More" pair of Archive/Spam/Trash, the account's own
 * Folders, and the Workspace pages. Counts are the folders' real
 * numbers from the mailboxes list; the Inbox's unread is the one the
 * accent speaks for. Archive earns its row only when the account has
 * an archive mailbox, so the rail never promises a folder that is not
 * there.
 */
export function Sidebar({
  openMobile,
  onCloseMobile,
  activeFolder,
  onOpenFolder,
  onOpenCompose,
  activePage,
  onOpenPage,
  mailboxes,
  colorFor,
  onCreateFolder,
  onRenameFolder,
  onDestroyFolder,
}: SidebarProps) {
  const [collapsed, setCollapsed] = useState<boolean>(
    () => {
      if (typeof window === 'undefined') return false;
      return window.localStorage.getItem(COLLAPSED_KEY) === '1';
    },
  );
  const [moreOpen, setMoreOpen] = useState(true);
  const [newFolderOpen, setNewFolderOpen] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [newFolderColor, setNewFolderColor] = useState(FOLDER_COLORS[0].value);
  const [creating, setCreating] = useState(false);
  const [editingFolderId, setEditingFolderId] = useState<string | null>(null);
  const [editingFolderName, setEditingFolderName] = useState('');
  const [deletingFolder, setDeletingFolder] = useState<Mailbox | null>(null);
  const [folderError, setFolderError] = useState('');

  function toggleCollapsed(next: boolean) {
    setCollapsed(next);
    try {
      window.localStorage.setItem(COLLAPSED_KEY, next ? '1' : '0');
    } catch {
      // storage blocked — the preference just will not stick
    }
  }

  const inboxUnread = findSystemMailbox(mailboxes, 'inbox')?.unreadEmails ?? 0;
  const draftsCount = findSystemMailbox(mailboxes, 'drafts')?.totalEmails ?? 0;
  const spamCount = findSystemMailbox(mailboxes, 'spam')?.totalEmails ?? 0;
  const trashCount = findSystemMailbox(mailboxes, 'trash')?.totalEmails ?? 0;

  const primary: NavRow[] = [
    {
      key: 'inbox',
      label: 'Inbox',
      icon: Inbox,
      count: inboxUnread,
      emphasize: inboxUnread > 0,
    },
    { key: 'starred', label: 'Starred', icon: Star, count: 0 },
    { key: 'sent', label: 'Sent', icon: Send, count: 0 },
    { key: 'drafts', label: 'Drafts', icon: FileText, count: draftsCount },
  ];
  // The snooze row the reference carries has no back end here, so it
  // is not drawn: the rail names only folders that answer.
  const more: NavRow[] = [
    {
      key: 'archive',
      label: 'Archive',
      icon: Archive,
      count: findSystemMailbox(mailboxes, 'archive')?.totalEmails ?? 0,
      visible: findSystemMailbox(mailboxes, 'archive') !== null,
    },
    { key: 'spam', label: 'Spam', icon: MailWarning, count: spamCount },
    { key: 'trash', label: 'Trash', icon: Trash2, count: trashCount },
  ];
  const folders = customFolders(mailboxes);

  function openNewFolder() {
    setNewFolderName('');
    setNewFolderColor(FOLDER_COLORS[0].value);
    setFolderError('');
    setNewFolderOpen(true);
  }

  async function handleCreateFolder(e: FormEvent) {
    e.preventDefault();
    const name = newFolderName.trim();
    if (!name || creating) return;
    setFolderError('');
    setCreating(true);
    try {
      await onCreateFolder(name, newFolderColor);
      setNewFolderOpen(false);
    } catch (err) {
      setFolderError(err instanceof Error ? err.message : 'The folder could not be created.');
    } finally {
      setCreating(false);
    }
  }

  async function handleRenameFolderSubmit(e: FormEvent, folderId: string) {
    e.preventDefault();
    const name = editingFolderName.trim();
    if (!name) return;
    setFolderError('');
    try {
      await onRenameFolder(folderId, name);
      setEditingFolderId(null);
      setEditingFolderName('');
    } catch (err) {
      setFolderError(err instanceof Error ? err.message : 'The rename could not be saved.');
    }
  }

  async function handleDeleteFolder() {
    if (!deletingFolder) return;
    const target = deletingFolder;
    setDeletingFolder(null);
    setFolderError('');
    try {
      await onDestroyFolder(target.id);
    } catch (err) {
      setFolderError(err instanceof Error ? err.message : 'The folder could not be deleted.');
    }
  }

  function handleFolderClick(slug: string) {
    onOpenFolder(slug);
    onCloseMobile();
  }

  const rowState = (isActive: boolean) =>
    cn(
      'flex min-h-[34px] w-full items-center gap-2.5 rounded-lg px-2.5 text-[13px] transition-colors',
      isActive
        ? 'bg-accent-subtle font-semibold text-accent'
        : 'font-medium text-ink hover:bg-surface-hover',
    );

  const iconState = (isActive: boolean) =>
    cn('h-4 w-4 shrink-0', isActive ? 'text-accent' : 'text-ink-faint');

  const countBadge = (row: NavRow) =>
    row.count > 0 ? (
      <span
        className={cn(
          'ml-auto shrink-0 font-mono text-[11px] tabular-nums',
          row.emphasize ? 'font-bold text-accent' : 'text-ink-faint',
        )}
      >
        {row.count}
      </span>
    ) : null;

  const sidebarContent = (
    <div className="flex h-full select-none flex-col border-r border-hairline bg-surface-rail dark:border-hairline dark:bg-surface-rail">
      {/* The brand bar: the mark, the word, and the compact switch. */}
      <div className="flex h-14 shrink-0 items-center justify-between gap-2 px-3.5">
        <div className="flex min-w-0 items-center gap-2.5">
          <Image
            src="/logo.png"
            alt="FIDScript"
            width={28}
            height={28}
            className={cn('shrink-0 rounded-md', collapsed ? 'h-7 w-7' : 'h-7 w-7')}
          />
          {!collapsed && (
            <span className="truncate font-display text-sm font-bold tracking-wide text-ink-strong">
              fidscript
            </span>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => toggleCollapsed(!collapsed)}
            className="icon-btn hidden lg:inline-flex"
            aria-label={collapsed ? 'Expand the navigation' : 'Collapse the navigation'}
            data-tip={collapsed ? 'Expand' : 'Collapse'}
          >
            {collapsed ? (
              <PanelLeftOpen className="h-4 w-4" />
            ) : (
              <PanelLeftClose className="h-4 w-4" />
            )}
          </button>
          <button
            type="button"
            onClick={onCloseMobile}
            className="icon-btn lg:hidden"
            aria-label="Close navigation menu"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Compose: the one prominent control, quiet in compact mode. */}
      <div className={cn('shrink-0 px-3', collapsed ? 'pb-1' : 'pb-3')}>
        <button
          type="button"
          onClick={() => {
            onOpenCompose();
            onCloseMobile();
          }}
          aria-label="Compose new email"
          className={cn(
            'inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-xl bg-accent font-semibold text-accent-on shadow-xs transition-colors hover:bg-accent-hover',
            collapsed ? 'h-11 w-11 rounded-xl' : 'min-h-[40px] w-full px-4 text-sm',
          )}
          data-tip={collapsed ? 'Compose' : undefined}
        >
          <PenSquare className="h-4 w-4 shrink-0" />
          {!collapsed && <span>Compose</span>}
        </button>
      </div>

      {/* The navigation groups. */}
      <nav
        className="scroll-area flex-1 space-y-1 overflow-y-auto px-3 pb-4"
        aria-label="Mailbox navigation"
      >
        {folderError && (
          <div
            role="alert"
            className="rounded-lg border border-bad-subtle bg-bad-subtle px-3 py-2.5 text-xs font-medium text-bad"
          >
            {folderError}
          </div>
        )}

        {/* Primary */}
        <div className="pt-2">
          {!collapsed && (
            <GroupLabel>Primary</GroupLabel>
          )}
          <ul className="space-y-0.5">
            {primary.map((row) => (
              <NavRowButton
                key={row.key}
                row={row}
                collapsed={collapsed}
                isActive={activePage === null && activeFolder === row.key}
                onActivate={() => handleFolderClick(row.key)}
                rowState={rowState}
                iconState={iconState}
                countBadge={countBadge}
              />
            ))}
          </ul>
        </div>

        {/* More: Archive (when the account has one), Spam, Trash. */}
        {!collapsed && more.filter((row) => row.visible !== false).length > 0 && (
          <div className="pt-2">
            <button
              type="button"
              onClick={() => setMoreOpen((open) => !open)}
              className="flex w-full items-center justify-between rounded-lg px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wider text-ink-faint transition-colors hover:bg-surface-hover"
            >
              <span>More</span>
              {moreOpen ? (
                <ChevronsDownUp className="h-3.5 w-3.5" />
              ) : (
                <ChevronsUpDown className="h-3.5 w-3.5" />
              )}
            </button>
            {moreOpen && (
              <ul className="mt-0.5 space-y-0.5">
                {more
                  .filter((row) => row.visible !== false)
                  .map((row) => (
                    <NavRowButton
                      key={row.key}
                      row={row}
                      collapsed={false}
                      isActive={activePage === null && activeFolder === row.key}
                      onActivate={() => handleFolderClick(row.key)}
                      rowState={rowState}
                      iconState={iconState}
                      countBadge={countBadge}
                    />
                  ))}
              </ul>
            )}
          </div>
        )}
        {/* Compact mode: the secondary rows stay reachable, without the
            collapsible group they would sit under. */}
        {collapsed &&
          more
            .filter((row) => row.visible !== false)
            .map((row) => (
              <NavRowButton
                key={row.key}
                row={row}
                collapsed
                isActive={activePage === null && activeFolder === row.key}
                onActivate={() => handleFolderClick(row.key)}
                rowState={rowState}
                iconState={iconState}
                countBadge={countBadge}
              />
            ))}

        {/* The account's own folders. */}
        <div className="pt-3">
          {!collapsed ? (
            <div className="flex items-center justify-between px-2.5">
              <GroupLabel>
                Folders
              </GroupLabel>
              <button
                type="button"
                onClick={openNewFolder}
                className="icon-btn h-6 w-6"
                aria-label="Create custom folder"
                data-tip="New folder"
              >
                <FolderPlus className="h-3.5 w-3.5" />
              </button>
            </div>
          ) : (
            <div className="flex items-center justify-center px-2.5">
              <button
                type="button"
                onClick={openNewFolder}
                className="icon-btn h-6 w-6"
                aria-label="Create custom folder"
                data-tip="New folder"
              >
                <FolderPlus className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          <ul className="space-y-0.5">
            {folders.map((folder) => {
              const slug = `id-${folder.id}`;
              const isActive = activePage === null && activeFolder === slug;
              const paint = colorFor[folder.id];

              if (editingFolderId === folder.id && !collapsed) {
                return (
                  <li key={folder.id} className="px-1 py-1">
                    <form
                      onSubmit={(e) => handleRenameFolderSubmit(e, folder.id)}
                      className="flex items-center gap-1"
                    >
                      <input
                        type="text"
                        autoFocus
                        value={editingFolderName}
                        onChange={(e) => setEditingFolderName(e.target.value)}
                        maxLength={40}
                        className="field-input h-7 flex-1 text-xs"
                      />
                      <button
                        type="submit"
                        className="icon-btn h-6 w-6"
                        aria-label="Confirm rename"
                      >
                        <Check className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingFolderId(null)}
                        className="icon-btn h-6 w-6"
                        aria-label="Cancel rename"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </form>
                  </li>
                );
              }

              return (
                <li key={folder.id} className={cn('group flex items-center', collapsed && 'justify-center')}>
                  <button
                    type="button"
                    onClick={() => handleFolderClick(slug)}
                    data-tip={collapsed ? folder.name : undefined}
                    className={cn(
                      collapsed ? 'w-full' : 'flex min-w-0 flex-1',
                      rowState(isActive),
                    )}
                  >
                    <span className="relative flex h-4 w-4 shrink-0 items-center justify-center">
                      <Folder
                        className={cn(
                          'h-4 w-4',
                          !paint && (isActive ? 'text-accent' : 'text-ink-faint'),
                        )}
                        style={paint ? { color: paint } : undefined}
                      />
                      {paint && !isActive && (
                        <span
                          aria-hidden
                          className="absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full border border-surface-primary"
                          style={{ backgroundColor: paint }}
                        />
                      )}
                    </span>
                    {!collapsed && (
                      <>
                        <span className="truncate">{folder.name}</span>
                        {folder.totalEmails > 0 && (
                          <span className="ml-auto shrink-0 font-mono text-[11px] tabular-nums text-ink-faint group-hover:hidden">
                            {folder.totalEmails}
                          </span>
                        )}
                      </>
                    )}
                  </button>
                  {!collapsed && (
                    <div className="hidden shrink-0 items-center gap-0.5 pr-1 group-hover:flex">
                      <button
                        type="button"
                        onClick={() => {
                          setEditingFolderId(folder.id);
                          setEditingFolderName(folder.name);
                        }}
                        className="icon-btn h-6 w-6"
                        aria-label={`Rename ${folder.name}`}
                        data-tip="Rename"
                      >
                        <Pencil className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeletingFolder(folder)}
                        className="icon-btn h-6 w-6 hover:text-bad!"
                        aria-label={`Delete ${folder.name}`}
                        data-tip="Delete"
                      >
                        <Trash2 className="h-3 w-3" />
                      </button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </div>

        {/* Workspace: the account's pages, inside the app. */}
        <div className="pt-3">
          {collapsed ? (
            <div className="flex justify-center px-2.5">
              <button
                type="button"
                onClick={() => toggleCollapsed(false)}
                className="icon-btn h-6 w-6"
                aria-label="Expand to see the workspace"
                data-tip="Expand"
              >
                <ChevronsUpDown className="h-3.5 w-3.5" />
              </button>
            </div>
          ) : (
            <>
              <GroupLabel>Workspace</GroupLabel>
              <ul className="space-y-0.5">
                {workspaceItems.map((item) => {
                  const Icon = item.icon;
                  const isActive = activePage === item.page;
                  return (
                    <li key={item.page}>
                      <button
                        type="button"
                        onClick={() => {
                          onOpenPage(item.page);
                          onCloseMobile();
                        }}
                        className={rowState(isActive)}
                      >
                        <Icon className={iconState(isActive)} />
                        <span className="truncate">{item.label}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </>
          )}
        </div>
      </nav>
    </div>
  );

  return (
    <>
      {/* Desktop rail: expanded 248px, collapsed 68px. */}
      <aside
        className={cn(
          'hidden h-full shrink-0 transition-[width] duration-150 lg:block',
          collapsed ? 'w-[68px]' : 'w-[248px]',
        )}
      >
        {sidebarContent}
      </aside>

      {/* The phone's drawer, over its scrim. */}
      {openMobile && (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <div
            className="fixed inset-0 bg-ink-strong/55 backdrop-blur-[1px]"
            onClick={onCloseMobile}
            aria-hidden="true"
          />
          <aside className="relative z-10 h-full w-[272px] max-w-[85vw] shadow-xl">
            {sidebarContent}
          </aside>
        </div>
      )}

      {/* New folder: a name and a paint, one small dialog. */}
      {newFolderOpen && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-surface-app/60 p-4 backdrop-blur-[1px] dark:bg-surface-app/80"
          onClick={() => setNewFolderOpen(false)}
        >
          <form
            onSubmit={handleCreateFolder}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm space-y-4 rounded-card border border-hairline bg-surface-primary p-5 shadow-xl"
            role="dialog"
            aria-modal="true"
            aria-labelledby="new-folder-title"
          >
            <div>
              <h2 id="new-folder-title" className="font-display text-base font-bold text-ink-strong">
                New folder
              </h2>
              <p className="mt-0.5 text-xs text-ink-muted">
                A folder under your mailbox, with a colour of its own.
              </p>
            </div>

            <div>
              <label htmlFor="new-folder-name" className="field-label">
                Name
              </label>
              <input
                id="new-folder-name"
                type="text"
                autoFocus
                value={newFolderName}
                onChange={(e) => setNewFolderName(e.target.value)}
                placeholder="For example: Newsletters"
                maxLength={40}
                className="field-input"
              />
            </div>

            <div>
              <span className="field-label">Colour</span>
              <div className="flex items-center gap-2.5">
                {FOLDER_COLORS.map((c) => (
                  <button
                    key={c.value}
                    type="button"
                    onClick={() => setNewFolderColor(c.value)}
                    className={cn(
                      'h-7 w-7 rounded-full transition-transform',
                      newFolderColor === c.value
                        ? 'scale-110 ring-2 ring-accent ring-offset-2 ring-offset-surface-primary'
                        : 'hover:scale-105',
                    )}
                    style={{ backgroundColor: c.value }}
                    aria-label={c.name}
                    data-tip={c.name}
                  />
                ))}
              </div>
            </div>

            {folderError ? (
              <p role="alert" className="text-xs font-medium text-bad">
                {folderError}
              </p>
            ) : null}

            <div className="flex items-center justify-end gap-2 border-t border-subtle-line pt-3">
              <Button variant="secondary" size="sm" onClick={() => setNewFolderOpen(false)}>
                Cancel
              </Button>
              <Button
                variant="primary"
                size="sm"
                type="submit"
                disabled={!newFolderName.trim()}
                loading={creating}
              >
                Create folder
              </Button>
            </div>
          </form>
        </div>
      )}

      {/* Deleting a folder is the rail's one question. */}
      <ConfirmDialog
        open={deletingFolder !== null}
        title={`Delete “${deletingFolder?.name ?? ''}”?`}
        description="The folder and everything in it are removed. This cannot be undone."
        confirmLabel="Delete folder"
        danger
        onConfirm={() => void handleDeleteFolder()}
        onCancel={() => setDeletingFolder(null)}
      />
    </>
  );
}

function GroupLabel({ children }: { children: ReactNode }) {
  return (
    <div className="mb-1.5 px-2.5 text-[11px] font-semibold uppercase tracking-wider text-ink-faint">
      {children}
    </div>
  );
}

/**
 * One navigation row: the icon, the name, the count — or, in compact
 * mode, the icon alone with its tooltip doing the naming.
 */
function NavRowButton({
  row,
  collapsed,
  isActive,
  onActivate,
  rowState,
  iconState,
  countBadge,
}: {
  row: NavRow;
  collapsed: boolean;
  isActive: boolean;
  onActivate: () => void;
  rowState: (active: boolean) => string;
  iconState: (active: boolean) => string;
  countBadge: (row: NavRow) => ReactNode;
}) {
  const Icon = row.icon;
  return (
    <li className={cn(collapsed && 'flex justify-center')}>
      <button
        type="button"
        onClick={onActivate}
        data-tip={collapsed ? row.label : undefined}
        className={rowState(isActive)}
      >
        <Icon className={iconState(isActive)} />
        {!collapsed && <span className="truncate">{row.label}</span>}
        {!collapsed && countBadge(row)}
      </button>
    </li>
  );
}
