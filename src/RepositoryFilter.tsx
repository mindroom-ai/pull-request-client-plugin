import { useEffect, useId, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import FocusTrap from 'focus-trap-react';
import type { RectCords } from 'folds';
import { Check, ChevronDown, Minus, Search } from 'lucide-react';
import { usePluginTranslation } from '@mindroom/client-sdk/core';
import { Button, Menu, PopOut, TextField, useScreenSize } from '@mindroom/client-sdk/ui';
import {
  buildRepositoryGroups,
  ownerFilterChecked,
  toggleOwnerFilter,
  toggleRepoFilter,
  type PullRequestsPageState,
} from './pullRequestsPageState';
import { pluginRootStyle } from './theme';

export function RepositoryFilter({
  groups,
  selection,
  onChange,
  fallbackFocusRef,
}: {
  groups: ReturnType<typeof buildRepositoryGroups>;
  selection: Pick<PullRequestsPageState, 'owners' | 'repos'>;
  onChange: (filter: Pick<PullRequestsPageState, 'owners' | 'repos'>) => void;
  fallbackFocusRef: RefObject<HTMLInputElement | null>;
}) {
  const t = usePluginTranslation('pull-requests');
  const mobile = useScreenSize() === 'Mobile';
  const countPrefix = useId();
  const [anchor, setAnchor] = useState<RectCords>();
  const [query, setQuery] = useState('');
  const trigger = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const refocus = useRef(false);
  useEffect(() => {
    if (anchor || !refocus.current) return;
    refocus.current = false;
    const target = trigger.current?.isConnected ? trigger.current : fallbackFocusRef.current;
    target?.focus({ preventScroll: true });
  }, [anchor, fallbackFocusRef]);

  const { owners, repos } = selection;
  const choices = groups.flatMap((group) =>
    group.repos.map((repo) => ({ ...repo, owner: group.name }))
  );
  const hasSelection = owners.length + repos.length > 0;
  if (!anchor && !hasSelection && choices.length <= 1) return null;
  const selectedOwners = groups.filter(({ key }) => owners.includes(key));
  const selectedRepos = choices.filter(({ key }) => repos.includes(key));
  const paths = selectedRepos.map(({ owner, name }) => `${owner}/${name}`);
  const onlyRepo = selectedRepos[0];
  const count =
    selectedRepos.length +
    selectedOwners.reduce(
      (sum, group) =>
        sum +
        (group.repos.filter((repo) => repo.count > 0 && !repos.includes(repo.key)).length ||
          Number(!group.count)),
      0
    );
  let label = t('prPage.repositories');
  if (repos.length === 0 && owners.length > 0) {
    label =
      owners.length === 1
        ? (selectedOwners[0]?.name ?? label)
        : t('prPage.organizationCount', { count: owners.length });
  } else if (owners.length === 0 && selectedRepos.length === 1 && onlyRepo) {
    label = choices.some(
      (repo) => repo.key !== onlyRepo.key && repo.name.toLowerCase() === onlyRepo.name.toLowerCase()
    )
      ? `${onlyRepo.owner}/${onlyRepo.name}`
      : onlyRepo.name;
  } else if (hasSelection) {
    label = t('prPage.repositoryCount', { count });
  }
  const dialogLabel = t('prPage.repositoryFilter');
  const searchLabel = t('prPage.repositorySearch');
  const needle = query.trim().toLowerCase();
  const grouped = groups.length > 1 || groups.some((group) => group.repos.length === 0);
  const rows = !anchor
    ? []
    : groups.flatMap((group) => {
        const ownerMatch = group.key.includes(needle);
        const visible = ownerMatch
          ? group.repos
          : group.repos.filter(({ key }) => key.includes(needle));
        if (!(grouped && ownerMatch) && visible.length === 0) return [];
        const known = group.repos.map(({ key }) => key);
        const checked = ownerFilterChecked(selection, group.key, known);
        const header = {
          ...group,
          label: group.name,
          header: true,
          checked,
          mixed: !checked && known.some((key) => repos.includes(key)),
          toggle: () => onChange(toggleOwnerFilter(selection, group.key, known)),
        };
        return [
          ...(grouped ? [header] : []),
          ...visible.map((repo) => ({
            ...repo,
            label: `${group.name}/${repo.name}`,
            header: false,
            mixed: false,
            checked: owners.includes(group.key) || repos.includes(repo.key),
            toggle: () => onChange(toggleRepoFilter(selection, group.key, repo.key, known)),
          })),
        ];
      });
  const close = () => {
    setAnchor(undefined);
    setQuery('');
    return true;
  };
  const closeOutside = (event: Event) => {
    // The pop-out covers the trigger, so check where the press landed.
    const box = trigger.current?.getBoundingClientRect();
    refocus.current =
      event instanceof globalThis.MouseEvent &&
      !!box &&
      event.clientX >= box.left &&
      event.clientX <= box.right &&
      event.clientY >= box.top &&
      event.clientY <= box.bottom;
    if (refocus.current) event.preventDefault();
    return close();
  };
  const clearQuery = () => {
    setQuery('');
    search.current?.focus({ preventScroll: true });
  };
  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const { key, target, currentTarget } = event;
    if (key === 'Escape' && query) {
      event.preventDefault();
      event.stopPropagation();
      clearQuery();
    } else if (key === 'ArrowDown' || key === 'ArrowUp') {
      // The field's clear icon is a Tab stop, not a row in the checklist.
      const stops = [
        search.current,
        ...currentTarget.querySelectorAll<HTMLButtonElement>(
          '[role="checkbox"], [data-clear-repos]'
        ),
      ].filter((stop) => stop !== null);
      const index = stops.findIndex((stop) => stop === target);
      if (index < 0) return;
      const next = stops[(index + (key === 'ArrowDown' ? 1 : -1) + stops.length) % stops.length];
      if (!next) return;
      event.preventDefault();
      next.focus({ preventScroll: true });
      const list = next.closest('.mrpr-repo-list');
      if (!list) return;
      const bounds = list.getBoundingClientRect();
      const row = next.getBoundingClientRect();
      if (row.top < bounds.top) list.scrollTop -= bounds.top - row.top;
      else if (row.bottom > bounds.bottom) list.scrollTop += row.bottom - bounds.bottom;
    }
  };

  const panel = (
    <FocusTrap
      focusTrapOptions={{
        initialFocus: mobile ? false : () => search.current!,
        fallbackFocus: () => (mobile ? menuRef.current! : search.current!),
        preventScroll: true,
        returnFocusOnDeactivate: false,
        clickOutsideDeactivates: closeOutside,
        // FocusTrap reads its options once; read the input, not the initial query closure.
        escapeDeactivates: () => {
          if (search.current?.value) return false;
          refocus.current = true;
          return close();
        },
      }}
    >
      <Menu
        ref={menuRef}
        tabIndex={-1}
        role="dialog"
        aria-label={dialogLabel}
        onKeyDown={handleKeyDown}
      >
        <div className="mrpr-root mrpr-repo-panel" style={pluginRootStyle()}>
          <TextField
            ref={search}
            type="search"
            ariaLabel={searchLabel}
            placeholder={searchLabel}
            before={<Search size={14} aria-hidden />}
            clear={query ? { label: t('clearSearch'), onClear: clearQuery } : undefined}
            value={query}
            onChange={(event) => setQuery(event.currentTarget.value)}
          />
          <div className="mrpr-repo-list">
            {rows.map((row) => {
              const countId = row.count > 0 ? `${countPrefix}-${row.key}` : undefined;
              return (
                <button
                  key={row.key}
                  type="button"
                  role="checkbox"
                  className="mrpr-repo-choice"
                  aria-checked={row.mixed ? 'mixed' : row.checked}
                  aria-label={row.label}
                  aria-describedby={countId}
                  onClick={row.toggle}
                  data-owner={row.header || undefined}
                  data-indent={(grouped && !row.header) || undefined}
                >
                  <span className="mrpr-checkbox-indicator" aria-hidden>
                    {row.mixed ? <Minus /> : row.checked ? <Check /> : null}
                  </span>
                  <span className="mrpr-truncate" title={row.name}>
                    {row.name}
                  </span>
                  {countId && (
                    <>
                      <span className="mrpr-repo-count" aria-hidden>
                        {row.count}
                      </span>
                      <span id={countId} className="mrpr-sr-only">
                        {t('prPage.pullRequestCount', { count: row.count })}
                      </span>
                    </>
                  )}
                </button>
              );
            })}
            {!rows.length && <p className="mrpr-status">{t('prPage.noMatchingRepositories')}</p>}
          </div>
          {hasSelection && (
            <Button
              size="sm"
              tone="neutral"
              fill="None"
              data-clear-repos=""
              onClick={() => {
                search.current?.focus({ preventScroll: true });
                onChange({ owners: [], repos: [] });
              }}
            >
              {t('prPage.clearRepositories')}
            </Button>
          )}
        </div>
      </Menu>
    </FocusTrap>
  );
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="mrpr-button mrpr-repo-trigger"
        aria-label={hasSelection ? t('prPage.repositorySelection', { label }) : dialogLabel}
        title={
          hasSelection
            ? [...selectedOwners.map(({ name }) => name), ...paths].join(', ')
            : dialogLabel
        }
        aria-haspopup="dialog"
        aria-expanded={Boolean(anchor)}
        data-active={hasSelection || undefined}
        onClick={(event) => {
          if (anchor) close();
          else setAnchor(event.currentTarget.getBoundingClientRect());
        }}
      >
        <span className="mrpr-truncate">{label}</span>
        <ChevronDown className="mrpr-icon mrpr-shrink-0" aria-hidden />
      </button>
      <PopOut anchor={anchor} position="Bottom" align="Start" offset={4} content={panel} />
    </>
  );
}
