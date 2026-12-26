import type { PcIconNameType } from '@icons/icons.index';
import { Injectable, computed, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { CAN_WRITE } from '@uxcommon/write-access';
import {
  ORG_MODE_IS_ELECTORAL,
  effectivePlanKey,
  isPrivilegedRole,
  planAllowsFeature,
  type GatedFeature,
  type ModuleId,
} from '@common';

import { AuthService } from '../auth/auth-service';
import { SidebarItems, flattenSidebarItems, sidebarLabel } from '../layout/sidebar/sidebar-items';
import { ThemeService } from '../layout/theme/theme-service';
import { CUSTOM_SECTIONS, SETTINGS_SECTIONS, WORKSPACE_NAV_GROUPS } from '../experiences/settings/settings.config';
import { BugReportDialogService } from './bug-report-dialog.service';
import { PersonalSettingsDialogService } from './personal-settings-dialog.service';
import { OrgModeService } from './org-mode.service';

/** A single command-palette action. `run` performs it; the palette closes afterward. */
export interface CommandAction {
  id: string;
  /** Verb + noun, sentence case — the same label the UI uses for this action. */
  label: string;
  icon: PcIconNameType;
  /** Extra words to match against (not shown), e.g. synonyms. */
  keywords?: string;
  run: () => void;
}

interface CreateCommand {
  label: string;
  url: string;
  keywords?: string;
  /** Offered only when the plan includes this. */
  feature?: GatedFeature;
  /** Offered only while this module is turned on. */
  module?: ModuleId;
}

const CREATE_COMMANDS: readonly CreateCommand[] = [
  { label: 'New person', url: '/people/add', keywords: 'contact supporter' },
  { label: 'New household', url: '/households/add', keywords: 'address' },
  { label: 'New company', url: '/companies/add', keywords: 'employer business' },
  { label: 'New task', url: '/tasks/add', keywords: 'to do' },
  {
    label: 'Record donation',
    url: '/donations?record=1',
    keywords: 'new gift',
    feature: 'donations',
    module: 'donations',
  },
  { label: 'New newsletter', url: '/newsletters/add', keywords: 'campaign send email' },
  { label: 'New list', url: '/lists/add', keywords: 'segment', feature: 'lists' },
  { label: 'New event', url: '/events/add', feature: 'volunteers' },
  { label: 'New shift', url: '/shifts/add', keywords: 'volunteer', feature: 'volunteers' },
  { label: 'New form', url: '/forms/add', keywords: 'signup petition survey', feature: 'forms' },
];

/**
 * Central registry + open-state for the command palette (⌘⇧K, and ⌘K on pages
 * with no grid). Navigation actions are GENERATED, never hand-listed:
 *
 *  - "Go to …" comes from `SidebarItems` — the same single source the sidebar and
 *    the g-chord table read — filtered by the same rules the sidebar applies
 *    (adminOnly by role, module visibility by org mode, the inbox plan gate) and
 *    labelled with the same per-mode words, so a church workspace offers
 *    "Go to Visitation" while a campaign offers "Go to Canvassing".
 *  - "Workspace settings → …" comes from `WORKSPACE_NAV_GROUPS` + the two section
 *    registries in settings.config.ts, for admins and owners only (the /workspace
 *    pages are adminOnly).
 *
 * New screens can still call {@link register} to add one-off actions.
 */
@Injectable({ providedIn: 'root' })
export class CommandPaletteService {
  private readonly router = inject(Router);
  private readonly theme = inject(ThemeService);
  private readonly bugReportDialog = inject(BugReportDialogService);
  private readonly personalSettings = inject(PersonalSettingsDialogService);
  private readonly auth = inject(AuthService);
  private readonly canWrite = inject(CAN_WRITE);
  private readonly orgMode = inject(OrgModeService);

  private readonly _isOpen = signal(false);
  public readonly isOpen = this._isOpen.asReadonly();

  private readonly _extra = signal<CommandAction[]>([]);

  /** "Go to …" for every route the sidebar (or its g-chords) would let this user reach. */
  private readonly navActions = computed<CommandAction[]>(() => {
    const user = this.auth.getUserSignal()();
    const privileged = isPrivilegedRole(user?.role);
    const visibilities = this.orgMode.moduleVisibilities();
    const terms = this.orgMode.terms();
    const inboxAllowed = planAllowsFeature(effectivePlanKey(user?.tenant_plan, user?.tenant_demo_mode_at), 'inbox');

    const flat = flattenSidebarItems(SidebarItems);

    const actions: CommandAction[] = [];
    for (const item of flat) {
      const route = item.route;
      // Entries without a route or an icon are structure (headings, the hidden '/'
      // alias), not destinations. `hidden` items stay IN: Households, Companies and
      // the Task board are deliberately chord-only, and the palette is the other
      // keyboard path to them.
      if (!route || !item.icon) continue;
      if (item.type === 'subheading' || item.type === 'bookmark') continue;
      if (item.adminOnly && !privileged) continue;
      const state = item.moduleId ? visibilities.get(item.moduleId) : undefined;
      if (state === 'offByMode' || state === 'offByUser') continue;
      if (route === '/inbox' && !inboxAllowed) continue;
      actions.push({
        id: `goto-${route}`,
        label: `Go to ${sidebarLabel(item, terms)}`,
        icon: item.icon,
        // The mode-neutral name stays matchable, so "canvassing" still finds
        // church mode's "Go to Visitation".
        keywords: `${item.name} navigate open`,
        run: () => this.go(route),
      });
    }
    return actions;
  });

  /** "Workspace settings → …" deep links, admins and owners only. */
  private readonly settingsActions = computed<CommandAction[]>(() => {
    const user = this.auth.getUserSignal()();
    if (!isPrivilegedRole(user?.role)) return [];

    const byId = new Map<string, { title: string; icon: PcIconNameType }>();
    for (const s of SETTINGS_SECTIONS) byId.set(s.id, { title: s.title, icon: s.icon });
    for (const s of CUSTOM_SECTIONS) byId.set(s.id, { title: s.title, icon: s.icon });

    // Same nav rule as the settings page's own sidebar: Campaigns is hidden from
    // non-electoral organizations — a church has no election to add (REVIEW7 D8). The route
    // still resolves for deep links; this only stops the palette advertising it.
    const electoral = ORG_MODE_IS_ELECTORAL[this.orgMode.mode()];

    const actions: CommandAction[] = [];
    for (const group of WORKSPACE_NAV_GROUPS) {
      for (const id of group.ids) {
        if (id === 'campaigns' && !electoral) continue;
        const meta = byId.get(id);
        if (!meta) continue;
        actions.push({
          id: `workspace-${id}`,
          label: `Workspace settings → ${meta.title}`,
          icon: meta.icon,
          keywords: `settings configure workspace admin ${id.replace(/-/g, ' ')}`,
          run: () => this.go(`/workspace/${id}`),
        });
      }
    }
    return actions;
  });

  /** "New …" for everything this user may create here. A Viewer may not create anything. */
  private readonly createActions = computed<CommandAction[]>(() => {
    if (!this.canWrite()) return [];
    const user = this.auth.getUserSignal()();
    const plan = effectivePlanKey(user?.tenant_plan, user?.tenant_demo_mode_at);
    return CREATE_COMMANDS.filter(
      ({ feature, module }) =>
        (!feature || planAllowsFeature(plan, feature)) && (!module || this.orgMode.isEnabled(module)),
    ).map(({ label, url, keywords }) => ({
      id: `create-${url}`,
      label,
      icon: 'plus',
      keywords: `create add ${keywords ?? ''}`,
      run: () => this.go(url),
    }));
  });

  /** Actions that DO something rather than go somewhere. */
  private readonly core: CommandAction[] = [
    {
      id: 'report-bug',
      label: 'Report a bug',
      icon: 'bug-ant',
      keywords: 'issue problem feedback broken error crash',
      run: () => this.bugReportDialog.open(),
    },
    {
      id: 'toggle-theme',
      label: 'Toggle dark mode',
      icon: 'moon',
      keywords: 'light theme appearance',
      run: () => this.theme.toggleTheme(),
    },
    {
      id: 'open-settings',
      label: 'Open settings',
      icon: 'cog-6-tooth',
      keywords: 'preferences account notifications',
      run: () => this.personalSettings.open(),
    },
  ];

  /** All registered actions: navigation first, then workspace sections, then the rest. */
  public readonly actions = computed<CommandAction[]>(() => [
    ...this.navActions(),
    ...this.settingsActions(),
    ...this.createActions(),
    ...this.core,
    ...this._extra(),
  ]);

  public open(): void {
    this._isOpen.set(true);
  }

  public close(): void {
    this._isOpen.set(false);
  }

  public toggle(): void {
    this._isOpen.update((v) => !v);
  }

  /** Register additional actions (e.g. from a newly-loaded screen). Ignores duplicate ids. */
  public register(actions: CommandAction[]): void {
    this._extra.update((existing) => {
      const seen = new Set(existing.map((a) => a.id));
      return [...existing, ...actions.filter((a) => !seen.has(a.id))];
    });
  }

  private go(url: string): void {
    void this.router.navigateByUrl(url);
  }
}
