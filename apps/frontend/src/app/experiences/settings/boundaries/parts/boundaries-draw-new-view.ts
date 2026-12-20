import { Component, inject, input } from '@angular/core';
import type { FieldTree } from '@angular/forms/signals';
import { RouterLink } from '@angular/router';
import { Icon } from '@icons/icon';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { Card } from '@uxcommon/components/card/card';
import { Input } from '@uxcommon/components/input/input';
import { Select } from '@uxcommon/components/select/select';
import { Textarea } from '@uxcommon/components/textarea/textarea';

import { getUserErrorMessage } from '../../../../services/api/user-message';
import type { SetFormValue } from '../boundaries-settings.model';
import { BoundariesPageState } from '../boundaries-settings.state';
import { BoundariesService } from '../services/boundaries-service';

/**
 * The "draw a new map" view of the boundary map settings page: the warning that hand-drawn areas
 * are approximate, and the form that names the new map and says what it covers. Creating the map
 * opens it on the map view with drawing switched on.
 *
 * The form is the page's one set form, passed in as `form`; the upload view binds the same one.
 * Its values, and the questions the chosen jurisdiction asks, are in `BoundariesPageState`.
 *
 * The host element carries `space-y-5`, the same class the page's own container has, so the blocks
 * of this view keep the vertical spacing they had as direct children of that container.
 */
@Component({
  selector: 'pc-boundaries-draw-new-view',
  imports: [Card, Icon, Input, RouterLink, Select, Textarea],
  templateUrl: './boundaries-draw-new-view.html',
  host: { class: 'block space-y-5' },
})
export class BoundariesDrawNewViewComponent {
  private readonly alerts = inject(AlertService);
  private readonly boundaries = inject(BoundariesService);
  private readonly state = inject(BoundariesPageState);

  /** The page's one set form, shared with the upload view. */
  public readonly form = input.required<FieldTree<SetFormValue>>();

  protected readonly jurisdictionOptions = this.state.jurisdictionOptions;
  protected readonly roleOptions = this.state.roleOptions;
  protected readonly chamberOptions = this.state.chamberOptions;
  protected readonly saving = this.state.saving;
  protected readonly setSpec = this.state.setSpec;
  protected readonly setRegionOptions = this.state.setRegionOptions;

  protected showList(): Promise<void> {
    return this.state.showList();
  }

  // ── Creating a map ────────────────────────────────────────────────────────────────────────────

  protected async createDrawnSet(): Promise<void> {
    this.form()().markAsTouched();
    if (this.form()().invalid() || this.saving()) return;

    this.saving.set(true);
    try {
      const created = await this.boundaries.createDrawnSet({
        ...this.state.setInputFromForm(),
        description: this.state.setPayload().description.trim() || null,
      });
      this.state.sets.update((sets) => [created, ...sets]);
      this.alerts.showSuccess(`${created.label} is ready. Draw its first area on the map.`);
      await this.state.openMap(created);
      this.state.drawing.set(true);
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, 'Could not create the map.'));
    } finally {
      this.saving.set(false);
    }
  }
}
