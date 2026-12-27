import type { FieldReportRangeType, IAuthKeyPayload } from '../../../../../../../libs/common/src';
import { TURF_MODE_LABELS } from '../../../../../../../libs/common/src';
import { escapeCsvCell } from '../../../lib/csv';
import { loadTenantTimeZone } from '../../../lib/local-time';
import { fieldReportWindow, todayWindow } from '../lib/report-window';
import type { FieldReport } from '../repositories/turf-knocks.repo';
import type { InFieldToday } from '../types';
import { type CanvassingDeps, CanvassingService } from './canvassing-service.base';

/** Today's in-field counts, the field report and its CSV export. */
export class FieldReportService extends CanvassingService {
  /**
   * `loadFieldReport` is how the CSV export reads the report it formats. The controller passes
   * its own `getFieldReport`, so the export goes through the controller method as it did before.
   */
  constructor(
    deps: CanvassingDeps,
    private readonly loadFieldReport: (auth: IAuthKeyPayload, input: FieldReportRangeType) => Promise<FieldReport>,
  ) {
    super(deps);
  }

  public async getInFieldToday(auth: IAuthKeyPayload): Promise<InFieldToday> {
    const timeZone = await loadTenantTimeZone(this.knocks.db, auth.tenant_id);
    const { from, to } = todayWindow(new Date(), timeZone);
    const summary = await this.knocks.getWindowSummary({ tenant_id: auth.tenant_id, from, to });
    return { doorsKnocked: summary.doors, conversations: summary.conversations, responseMix: summary.responseMix };
  }

  public async getFieldReport(auth: IAuthKeyPayload, input: FieldReportRangeType): Promise<FieldReport> {
    const time_zone = await loadTenantTimeZone(this.knocks.db, auth.tenant_id);
    const { from, to } = fieldReportWindow(input, new Date(), time_zone);
    return this.knocks.getFieldReport({ tenant_id: auth.tenant_id, from, to, time_zone });
  }

  /** "Report exported — doors, conversations and responses by team and by day (CSV)." */
  public async exportFieldReportCsv(
    auth: IAuthKeyPayload,
    input: FieldReportRangeType,
  ): Promise<{ filename: string; content: string }> {
    const report = await this.loadFieldReport(auth, input);
    const lines: string[] = [];
    lines.push('Section,Key,Doors,Conversations,Support IDs');
    lines.push(['Totals', 'all', report.doors, report.conversations, report.supportIds].map(escapeCsvCell).join(','));
    for (const t of report.byTeam) {
      lines.push(['By team', t.team_name, t.doors, t.conversations, t.supportIds].map(escapeCsvCell).join(','));
    }
    // Only worth a section when more than one kind of outing happened — a single-mode
    // export would just repeat the Totals row under another name.
    if (report.byMode.length > 1) {
      for (const m of report.byMode) {
        lines.push(
          ['By mode', TURF_MODE_LABELS[m.mode], m.doors, m.conversations, m.supporter].map(escapeCsvCell).join(','),
        );
        if (m.mode === 'gotv') {
          lines.push(['By mode', 'Get out the vote: reminded', m.reminded, '', ''].map(escapeCsvCell).join(','));
          lines.push(
            ['By mode', 'Get out the vote: already voted', m.already_voted, '', ''].map(escapeCsvCell).join(','),
          );
        }
      }
    }
    for (const d of report.perDay) {
      lines.push(['By day', d.day, d.doors, d.conversations, ''].map(escapeCsvCell).join(','));
    }
    return { filename: `canvass-field-report-${input.range}.csv`, content: lines.join('\n') };
  }
}
