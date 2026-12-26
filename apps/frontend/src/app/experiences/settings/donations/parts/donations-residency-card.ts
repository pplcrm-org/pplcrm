import { Component, computed, inject, signal } from '@angular/core';
import { ADDRESS_COUNTRIES, CA_PROVINCES, FRENCH_REGIONS, GERMAN_STATES, INDIAN_STATES, US_STATES } from '@common';
import { Icon } from '@icons/icon';
import { AlertService } from '@uxcommon/components/alerts/alert-service';

import { DonationsSettingsState } from '../donations-settings.state';
import { getUserErrorMessage } from '../../../../services/api/user-message';

/**
 * The "Residency Restrictions" card of the donations settings page: the switch that turns the
 * restriction on, the allowed-countries picker, the province and state checkboxes for the chosen
 * countries, and the "Confirm residency settings" control.
 *
 * The switch, the countries and the regions are in `DonationsSettingsState`: this card writes
 * them there, and the page's Save and Reset read and reload them there. The confirmation is also
 * there, because the page's "Donations are paused" banner shows it too. `confirmResidency()` is
 * this card's own request and is not part of the page's Save.
 *
 * The host element is `display: contents`, so the card is still the grid item of the page's
 * two-column grid, as it was before it had a component of its own. The card's root element keeps
 * `id="residency-restrictions-card"`, which the paused banner links to.
 */
@Component({
  selector: 'pc-donations-residency-card',
  imports: [Icon],
  templateUrl: './donations-residency-card.html',
  host: { class: 'contents' },
})
export class DonationsResidencyCardComponent {
  private readonly alerts = inject(AlertService);
  private readonly state = inject(DonationsSettingsState);

  // Residency gate: donations stay paused until the tenant confirms residency restrictions once.
  protected readonly residencyAcknowledged = this.state.residencyAcknowledged;
  private readonly residencyContext = this.state.residencyContext;
  /** Spinner state for the residency card's own "Confirm residency settings" control — separate
   * from `isSaving` so confirming residency never reads as saving the whole page. */
  protected readonly isConfirmingResidency = signal(false);

  protected readonly restrictResidency = this.state.restrictResidency;

  // New multi-country autocomplete & states checkboxes
  protected readonly selectedCountries = this.state.selectedCountries;
  protected readonly selectedRegions = this.state.selectedRegions;

  protected readonly countrySearch = signal('');
  protected readonly showCountryDropdown = signal(false);

  protected readonly allCountries = ADDRESS_COUNTRIES;

  // Shared with the check of a donor's address, so that a region has one code and one name.
  protected readonly canadaProvinces = CA_PROVINCES;
  protected readonly usStates = US_STATES;
  protected readonly germanyStates = GERMAN_STATES;
  protected readonly franceRegions = FRENCH_REGIONS;
  protected readonly indiaStates = INDIAN_STATES;

  protected readonly availableCountriesToSelect = computed(() => {
    const search = this.countrySearch().toLowerCase().trim();
    const selected = new Set(this.selectedCountries());
    return this.allCountries.filter(
      (c) => !selected.has(c.code) && (c.name.toLowerCase().includes(search) || c.code.toLowerCase().includes(search)),
    );
  });

  /** Restricting by residency with no country selected is silently permissive — the backend
   * matches on the donor's country against the allowed list, so an empty list denies nothing. */
  protected readonly residencyNoCountriesWarning = computed(
    () => this.restrictResidency() && this.selectedCountries().length === 0,
  );

  protected readonly isCanadaSelected = computed(() => this.selectedCountries().includes('CA'));
  protected readonly isUsaSelected = computed(() => this.selectedCountries().includes('US'));
  protected readonly isGermanySelected = computed(() => this.selectedCountries().includes('DE'));
  protected readonly isFranceSelected = computed(() => this.selectedCountries().includes('FR'));
  protected readonly isIndiaSelected = computed(() => this.selectedCountries().includes('IN'));

  protected selectCountry(country: { code: string; name: string }) {
    this.selectedCountries.update((list) => [...list, country.code]);
    this.countrySearch.set('');
    this.showCountryDropdown.set(false);
  }

  protected removeCountry(code: string) {
    this.selectedCountries.update((list) => list.filter((c) => c !== code));
    // Clean up regions for removed countries
    if (code === 'CA') {
      const provinceCodes = new Set(this.canadaProvinces.map((p) => p.code));
      this.selectedRegions.update((list) => list.filter((r) => !provinceCodes.has(r)));
    } else if (code === 'US') {
      const stateCodes = new Set(this.usStates.map((s) => s.code));
      this.selectedRegions.update((list) => list.filter((r) => !stateCodes.has(r)));
    } else if (code === 'DE') {
      const stateCodes = new Set(this.germanyStates.map((s) => s.code));
      this.selectedRegions.update((list) => list.filter((r) => !stateCodes.has(r)));
    } else if (code === 'FR') {
      const regionCodes = new Set(this.franceRegions.map((r) => r.code));
      this.selectedRegions.update((list) => list.filter((r) => !regionCodes.has(r)));
    } else if (code === 'IN') {
      const stateCodes = new Set(this.indiaStates.map((s) => s.code));
      this.selectedRegions.update((list) => list.filter((r) => !stateCodes.has(r)));
    }
  }

  protected toggleRegion(code: string) {
    this.selectedRegions.update((list) => (list.includes(code) ? list.filter((r) => r !== code) : [...list, code]));
  }

  protected getCountryName(code: string): string {
    const found = this.allCountries.find((c) => c.code === code);
    return found ? found.name : code;
  }

  /**
   * The residency card's own confirm control — the ONLY action on this page that lifts the
   * fail-closed `donations.residency_acknowledged` gate (see donation-guards.ts). Deliberately
   * separate from the page's general `save()` (in `DonationsSettingsState`): that save covers
   * unrelated fields (the fallback limit, tax tiers, the whole receipts configuration), and an
   * admin filling those in has not necessarily read or confirmed the residency restrictions.
   * Persists the residency fields as currently shown, since "confirm" means confirming what's on
   * screen.
   */
  protected async confirmResidency() {
    this.isConfirmingResidency.set(true);
    try {
      const entries = [
        { key: 'donations.restrict_residency', value: this.restrictResidency() },
        { key: 'donations.allowed_countries', value: this.selectedCountries().join(',') },
        { key: 'donations.allowed_regions', value: this.selectedRegions().join(',') },
        { key: 'donations.residency_acknowledged', value: true },
      ];
      await this.state.store(entries);
      this.residencyAcknowledged.set(true);
      this.residencyContext.update((ctx) => (ctx ? { ...ctx, residencyAcknowledged: true } : ctx));
      this.alerts.showSuccess('Residency settings confirmed. Donations are no longer paused.');
    } catch (err) {
      this.alerts.showError(getUserErrorMessage(err, 'We couldn’t confirm the residency settings. Try again.'));
    } finally {
      this.isConfirmingResidency.set(false);
    }
  }
}
