import { Component, computed, inject, input } from '@angular/core';
import type { FieldTree } from '@angular/forms/signals';
import {
  BOUNDARY_MAX_FEATURES_PER_SET,
  BOUNDARY_MAX_SETS_PER_TENANT,
  BOUNDARY_MAX_VERTICES_PER_FEATURE,
  BOUNDARY_UPLOAD_MAX_LABEL,
} from '@common';
import { AlertService } from '@uxcommon/components/alerts/alert-service';
import { Card } from '@uxcommon/components/card/card';
import { FilePicker } from '@uxcommon/components/file-picker/file-picker';
import { Input } from '@uxcommon/components/input/input';
import { Notice } from '@uxcommon/components/notice/notice';
import { Select } from '@uxcommon/components/select/select';
import { countOf, formatNumber } from '@uxcommon/number-text';
import { PcNumberPipe } from '@uxcommon/pipes/number.pipe';

import { getUserErrorMessage } from '../../../../services/api/user-message';
import type { SetFormValue, UploadFormValue } from '../boundaries-settings.model';
import { BoundariesPageState } from '../boundaries-settings.state';
import {
  type BoundaryPropertyOption,
  checkBoundaryFileSize,
  guessCodeProperty,
  guessNameProperty,
  inspectBoundaryGeoJson,
} from '../boundary-geojson';
import { BoundariesService } from '../services/boundaries-service';

/**
 * The "upload a map" view of the boundary map settings page: choosing a GeoJSON file, saying which
 * property in it holds each area's name and code, and the form that names the map and says what it
 * covers. Adding the map opens it on the map view.
 *
 * Two forms are passed in, both built once by the page: `form` is the set form this view shares
 * with the "draw a new map" view, and `uploadForm` holds the two property choices. The chosen
 * file and what was found in it are in `BoundariesPageState`, because the page clears them when it
 * opens this view and a file still being read writes them even after this view has been left.
 *
 * The host element carries `space-y-5`, the same class the page's own container has, so the blocks
 * of this view keep the vertical spacing they had as direct children of that container.
 */
@Component({
  selector: 'pc-boundaries-upload-view',
  imports: [Card, FilePicker, Input, Notice, PcNumberPipe, Select],
  templateUrl: './boundaries-upload-view.html',
  host: { class: 'block space-y-5' },
})
export class BoundariesUploadViewComponent {
  private readonly alerts = inject(AlertService);
  private readonly boundaries = inject(BoundariesService);
  private readonly state = inject(BoundariesPageState);

  /** The page's one set form, shared with the "draw a new map" view. */
  public readonly form = input.required<FieldTree<SetFormValue>>();
  /** The page's one upload form: which property holds the name, and which holds the code. */
  public readonly uploadForm = input.required<FieldTree<UploadFormValue>>();

  protected readonly jurisdictionOptions = this.state.jurisdictionOptions;
  protected readonly roleOptions = this.state.roleOptions;
  protected readonly chamberOptions = this.state.chamberOptions;
  protected readonly maxSetsPerWorkspace = BOUNDARY_MAX_SETS_PER_TENANT;
  protected readonly maxAreasPerSet = formatNumber(BOUNDARY_MAX_FEATURES_PER_SET);
  protected readonly maxPointsPerArea = formatNumber(BOUNDARY_MAX_VERTICES_PER_FEATURE);
  protected readonly maxUploadLabel = BOUNDARY_UPLOAD_MAX_LABEL;

  protected readonly saving = this.state.saving;
  protected readonly setSpec = this.state.setSpec;
  protected readonly setRegionOptions = this.state.setRegionOptions;

  // ── The upload draft ──────────────────────────────────────────────────────────────────────────

  protected readonly chosenFile = this.state.chosenFile;
  protected readonly inspection = this.state.inspection;
  protected readonly fileError = this.state.fileError;
  protected readonly reading = this.state.reading;

  protected readonly propertyOptions = computed<readonly BoundaryPropertyOption[]>(
    () => this.inspection()?.properties ?? [],
  );

  /** The first three area names the chosen property produces, so a wrong choice is obvious. */
  protected readonly namePreview = computed<string[]>(() => {
    const key = this.state.uploadPayload().nameProperty;
    return this.propertyOptions().find((property) => property.key === key)?.samples ?? [];
  });

  protected showList(): Promise<void> {
    return this.state.showList();
  }

  // ── Uploading a map ───────────────────────────────────────────────────────────────────────────

  protected removeFile(): void {
    this.chosenFile.set(null);
    this.inspection.set(null);
    this.fileError.set(null);
  }

  protected async chooseFile(file: File): Promise<void> {
    this.removeFile();

    const sizeProblem = checkBoundaryFileSize(file.size);
    if (sizeProblem) {
      this.fileError.set(sizeProblem);
      return;
    }

    this.reading.set(true);
    try {
      const result = inspectBoundaryGeoJson(await file.text());
      if (!result.ok) {
        this.fileError.set(result.message);
        return;
      }
      const nameProperty = guessNameProperty(result.inspection.properties);
      this.chosenFile.set(file);
      this.inspection.set(result.inspection);
      this.state.uploadPayload.set({
        nameProperty,
        codeProperty: guessCodeProperty(result.inspection.properties, nameProperty),
      });
      this.uploadForm()().reset();
      if (!this.state.setPayload().label.trim()) {
        this.state.setPayload.update((value) => ({ ...value, label: file.name.replace(/\.(geo)?json$/i, '') }));
      }
    } catch {
      this.fileError.set('We couldn’t read that file. Check that it downloaded completely, then try again.');
    } finally {
      this.reading.set(false);
    }
  }

  protected async uploadSet(): Promise<void> {
    this.form()().markAsTouched();
    this.uploadForm()().markAsTouched();
    const file = this.chosenFile();
    if (!file || this.form()().invalid() || this.uploadForm()().invalid() || this.saving()) return;

    this.saving.set(true);
    try {
      const fileId = await this.boundaries.uploadOriginalFile(file);
      const { unreadable_count: leftOut, ...created } = await this.boundaries.uploadSet({
        ...this.state.setInputFromForm(),
        file_id: fileId,
        name_property: this.state.uploadPayload().nameProperty,
        code_property: this.state.uploadPayload().codeProperty || null,
      });
      this.state.sets.update((sets) => [created, ...sets]);
      this.alerts.showSuccess(
        `${created.label} added with ${countOf(created.feature_count, 'area')}. Matching your households against it has been queued.`,
      );
      if (leftOut > 0) {
        const areas = `${countOf(leftOut, 'area')} ${leftOut === 1 ? 'was' : 'were'}`;
        const outlines = leftOut === 1 ? 'its outline' : 'their outlines';
        this.alerts.showWarn(
          `${areas} left out because ${outlines} could not be read. Draw what is missing on the map, or export the file again, delete this map and add the new file.`,
        );
      }
      await this.state.openMap(created);
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t add that map. Try again.'));
    } finally {
      this.saving.set(false);
    }
  }
}
