import type { HelpArticle } from '../help-types';

export const DATA_ARTICLES: HelpArticle[] = [
  {
    id: 'import',
    category: 'data',
    title: 'Import from CSV',
    summary: 'Import people, companies, households or tasks from a CSV file. You can review the data before saving it.',
    keywords: [
      'import',
      'csv',
      'spreadsheet',
      'upload data',
      'migrate',
      'bulk add',
      'excel',
      'wizard',
      'companies',
      'households',
      'tasks',
    ],
    related: ['duplicates', 'importing-districts', 'export', 'tags-issues', 'add-people'],
    blocks: [
      {
        kind: 'p',
        text: 'Open **Data → Import / export** to see previous imports and exports. Select **Import CSV** to open the [import wizard](/imports/new). Choose people, companies, households or tasks. If you start from **Import CSV** in a grid toolbar, pplCRM selects the record type for you. Upload your file, match the columns and review the results. Nothing is saved until the final **Import** step.',
      },
      { kind: 'h2', id: 'prepare', text: 'Prepare the file' },
      {
        kind: 'list',
        items: [
          'Use a CSV with a header row. Column names like “First name”, “Email”, “Phone”, “Company”, or “Tags” are preselected automatically on the mapping step.',
          'For people: a **Company** column links each person to a company, creating the company if no existing one matches its name. Addresses do the same for households. A **Tags** column applies its comma-separated tags to just that person.',
          'A file can be up to **50 MB**, and each import has a per-file row limit that depends on your workspace’s plan — the wizard’s upload step shows your own limit before you start mapping. A bigger list still imports fine: split it into files under the limit and run them one at a time. An over-limit file is refused before anything is written: small files at the upload step, large ones as a failed import in history that names the actual row count and your limit.',
          'For companies and tasks the wizard needs a mapped **name** column. Rows without one are skipped. For households, rows matching an address you already have (or repeated in the file) are skipped, and new addresses are queued for geocoding — see [Geocoding, boundary matching, and what each costs](/help/geocoding-and-costs) for when that finishes.',
          'A households file that already names each row’s district, ward or precinct can bring those in too, with no lookup and no cost. See [Import district, ward and precinct columns](/help/importing-districts).',
          'Both UTF-8 and Excel-exported CSVs work as-is.',
        ],
      },
      { kind: 'h2', id: 'steps', text: 'The four steps' },
      {
        kind: 'steps',
        items: [
          {
            title: 'Upload',
            detail:
              'Drop the file or browse to it — up to 50 MB, and up to your workspace’s per-file row limit, which this step states. Most files show their full row and column counts right away. A large file (over about 2 MB) shows a preview of its first rows instead, enough to set up the mapping; the exact totals are counted while the import runs.',
          },
          {
            title: 'Map columns',
            detail:
              'Each column gets a best-guess field match. Review and correct it. Anything left unmapped shows a “Skipped” chip and is left out.',
          },
          {
            title: 'Review',
            detail:
              'For people, duplicates are matched by email, the same identity rule used everywhere in pplCRM. One choice covers every row that matches an existing person: **merge** (fills blank fields, never overwrites), **skip**, or **import as new anyway**. Most files list the matches right here; a large file is too big to scan in the browser, so the wizard says so and simply applies your choice while the import runs, reporting the results in the completion summary. Rows with a broken email address import without the email — a row with nothing else in it is skipped and counted. Add a comma-separated tag list and/or a list here too (tags also apply to household imports). Other types show a plain recap: how many rows will import and how many will be skipped, and why.',
          },
          {
            title: 'Import',
            detail:
              'Confirm the recap and click **Import N people** (or companies, households, tasks). The wizard uploads your file and the server does the rest — parsing, matching, and writing — in the background, so you can navigate away while it works. It lands in import history and the Activity log either way. If you stay, the done screen offers **View imported records**, **Import another file**, or **Back to import history**.',
          },
        ],
      },
      { kind: 'h2', id: 'after', text: 'After the import' },
      {
        kind: 'list',
        items: [
          'Spot-check a few records against the source file.',
          'If you chose "import as new anyway" for any matched duplicates, run the [Duplicates](/duplicates) finder to reconcile them when convenient.',
          'The import history row shows what type each import was and keeps the original file downloadable for 90 days — by the person who ran the import and by admins and owners; every import type records a reason for each skipped row, and a download link for those reasons appears whenever an import has skipped rows or rows lost to a chunk error.',
          'Deleting an import can optionally delete the people it created. A person you have since merged with someone who did not come from that import is kept. The dialog lists what else those people carry (gifts, receipts, event registrations, subscriptions), and the delete is refused while any of them holds an issued tax receipt — cancel those receipts first. If any of them were volunteers, their Canvass Companion access ends at once.',
        ],
      },
      { kind: 'h2', id: 'email-checkup', text: 'Email check-up' },
      {
        kind: 'p',
        text: 'Every people import runs a quiet check on each email address — no extra step, no third-party service. It looks up whether the address’s **domain can actually receive mail** (its DNS records) and whether it belongs to a known **disposable-email** provider. Addresses that fail either check are **suppressed**: they stay on the contact, but they’re left out of newsletters and automated emails. The completion email reports the numbers — checked, valid, suppressed, and any **likely typos** (for example `name@gmial.com`, which we flag but never change for you) and **role addresses** (`info@`, `admin@` — kept, never suppressed, since shared inboxes are legitimate contacts). Addresses we couldn’t verify (a slow or flaky DNS lookup) are always kept.',
      },
      {
        kind: 'callout',
        tone: 'warning',
        title: 'A dirty list can pause your sending',
        text: 'If a large import comes back with an unusually high rate of undeliverable addresses — the signature of a purchased or scraped list — sending is paused pending review, the same way a high [bounce rate](/help/sending-protections) does. Import only contacts who opted in.',
      },
      {
        kind: 'callout',
        tone: 'tip',
        title: 'Test with a small file first',
        text: 'Run a ten-row slice through the wizard before the full file. If the column mapping is off you fix ten records, not ten thousand.',
      },
    ],
  },
  {
    id: 'export',
    category: 'data',
    title: 'Export your data',
    summary: 'Download records as a CSV file or find a previous export.',
    keywords: ['export', 'csv', 'download', 'backup', 'report', 'extract', 'spreadsheet'],
    related: ['import', 'bulk-actions', 'filters'],
    blocks: [
      {
        kind: 'p',
        text: 'Look for **Export CSV** on supported grids such as People, Households and Lists. Where available, select specific rows before exporting. With filters on, the file holds only the rows that match them. Review the columns in your file. A CSV is not a complete workspace backup.',
      },
      {
        kind: 'p',
        text: 'A file that downloads straight from a grid holds the columns the grid is showing. Hidden columns are left out. In every grid export, text that starts with =, +, - or @ (a phone number such as +1 416 555 0100, for example) gets an apostrophe in front, so a spreadsheet shows it as text and does not run it as a formula.',
      },
      { kind: 'h2', id: 'exports-page', text: 'The Exports tab' },
      {
        kind: 'p',
        text: 'Large exports run in the background. Find their status under **Import / export → Exports**. Download the file when it is ready. A small export that downloaded directly to your browser may only have a history entry.',
      },
      {
        kind: 'p',
        text: 'The tab lists everyone’s exports so the workspace can see what has been extracted, but the file itself is yours: you can download or delete an export you requested, and organization admins and owners can download or delete any of them. A colleague’s export shows **Owner only** where the download and delete buttons would be, with their name in the **By** column, so you can see the export exists without being offered a button that would be refused. After 30 days the file is deleted and its row leaves the list; the Activity log entry stays. Exporting the workspace **user list** is limited to admins and owners, and the file leaves out deleted users.',
      },
      {
        kind: 'callout',
        tone: 'tip',
        title: 'Filter first, export second',
        text: 'Need “donors in Springfield since January”? Build the filter in the grid, confirm the match count, then export. The CSV is your report, no spreadsheet surgery required. See [Filters and the query builder](/help/filters).',
      },
      {
        kind: 'callout',
        tone: 'warning',
        title: 'Exports leave the safety of the app',
        text: 'A CSV on a laptop has none of the CRM’s access controls. Share exports deliberately and delete stale copies.',
      },
    ],
  },
  {
    id: 'duplicates',
    category: 'data',
    title: 'Find and merge duplicates',
    summary: 'Compare two records and decide whether to merge them or keep both.',
    keywords: ['duplicate', 'merge', 'dedupe', 'clean up', 'data quality', 'double entry'],
    related: ['import', 'bulk-actions', 'households', 'companies'],
    blocks: [
      {
        kind: 'p',
        text: 'pplCRM checks for duplicate people, households and companies every night. Open **Data → [Duplicates](/duplicates)** to review possible matches, including any missed during import.',
      },
      { kind: 'h2', id: 'review', text: 'Review and merge' },
      {
        kind: 'steps',
        items: [
          { title: 'Open [Duplicates](/duplicates)', detail: 'Choose people, households, or companies.' },
          {
            title: 'Compare the records',
            detail:
              'Each pair is marked **High confidence** or **Possible match**. Check why the records matched, such as a shared email address, then compare the fields that differ side by side.',
          },
          {
            title: 'Decide whether to merge',
            detail:
              'Check which record you’re keeping before you confirm. pplCRM fills in blank fields from the other record and preserves existing values. If the records belong to different people, households or companies, select **Not duplicates**. You won’t see that pair again.',
          },
        ],
      },
      {
        kind: 'callout',
        tone: 'warning',
        title: 'Merges are permanent',
        text: 'The duplicate record is removed for good. The confirmation names both records so you know exactly what is merging into what. When unsure, open both profiles first.',
      },
      {
        kind: 'p',
        text: 'To merge records from a grid, select exactly two rows and click **Merge** in the bulk action bar. See [Selection, bulk actions, and merging](/help/bulk-actions).',
      },
      {
        kind: 'callout',
        tone: 'warning',
        title: 'Merging two volunteers keeps only one volunteer record',
        text: 'If both people have a Companion volunteer record, the confirmation warns you that only the volunteer record linked to the profile you keep will remain. Phones signed in to the removed record lose access. If you remove the approved record, the volunteer must verify a new code and get administrator approval again before canvassing or making deliveries. See [Volunteer access approvals](/help/volunteer-access).',
      },
      {
        kind: 'callout',
        tone: 'tip',
        title: 'Make it a habit',
        text: 'A five-minute duplicates pass after every import keeps the database trustworthy, far cheaper than a heroic annual cleanup.',
      },
    ],
  },
  {
    id: 'importing-districts',
    category: 'data',
    title: 'Import district, ward and precinct columns',
    summary:
      'Use the electoral areas already listed in your voter file to assign districts without paying for address lookups.',
    keywords: [
      'district column',
      'ward column',
      'precinct column',
      'riding column',
      'voter file',
      'cd',
      'ld',
      'congressional district',
      'legislative district',
      'polling division',
      'import districts',
      'electoral geography',
    ],
    related: ['import', 'district-boundaries', 'geocoding-and-costs', 'campaign-jurisdictions'],
    blocks: [
      {
        kind: 'p',
        text: 'A purchased voter file — or an export from your party, or from a previous campaign — usually arrives with the electoral areas already filled in on every row: the congressional district, both legislative districts, the precinct. pplCRM reads those columns directly during a households import. Nothing is looked up, no outlines are needed, and it costs nothing. If you have a file like that, this is by far the fastest way to get electoral geography into the workspace, and it is worth doing before you go hunting for map files.',
      },
      { kind: 'h2', id: 'columns', text: 'Column names that are recognised' },
      {
        kind: 'p',
        text: 'On the **Map columns** step the wizard guesses from your header row. The guess ignores case, spaces and punctuation, so `Congressional District`, `congressional_district` and `CONGRESSIONALDISTRICT` are all the same header as far as it is concerned.',
      },
      {
        kind: 'list',
        items: [
          '**District** and **Riding** — a seat area.',
          '**Ward** — a seat area in most places, a voting subdivision in Massachusetts. You say which when the set is created; the column name never decides it.',
          '**Precinct**, **Poll** and **Polling division** — a voting subdivision. New York files that say **Election district** mean the same thing.',
          '**CD** and **Congressional district** — the US federal seat area.',
          '**LD** and **Legislative district** — a US state seat area. If your file has separate upper-chamber and lower-chamber columns, map each one; they are different maps and they are kept apart.',
        ],
      },
      {
        kind: 'p',
        text: 'A column named something we do not recognise is not lost. Every column on the **Map columns** step has a field picker, so choose the right field yourself and it imports exactly the same way. Anything you leave unmapped shows a “Skipped” chip and is left out, as always.',
      },
      { kind: 'h2', id: 'creates', text: 'What the import creates' },
      {
        kind: 'p',
        text: 'Each mapped column becomes one boundary set in your workspace — a named map with a declared role — and each row’s value becomes that household’s area name inside it. A file carrying `CD`, `LD` and `Precinct` columns produces three sets and three area names per household, and none of them overwrites another. See [Boundary maps](/help/district-boundaries).',
      },
      {
        kind: 'p',
        text: 'What you get from imported names, immediately: filter and sort [Households](/households) by area, count doors per area, build a smart [list](/lists) like “everyone in precinct 12”, and export by area. Turf cutting uses these areas as its boundaries too, but it also needs each door’s coordinates — see the geocoding note below.',
      },
      {
        kind: 'p',
        text: 'What you do not get: an outline. There is no shape to display, and — more importantly — nothing to place a **new** address into. A household typed in by hand next week, or arriving from a web form, has no value for that set until you import one for it or add the real map by upload or by drawing. If addresses keep arriving after the initial load, plan on getting the actual map eventually.',
      },
      {
        kind: 'callout',
        tone: 'tip',
        title: 'Tidy the column before you import, not after',
        text: 'Area names are matched as plain text, so `Ward 3`, `WARD 3` and `3` are three different areas. A file that spells the same ward two ways produces two areas where you wanted one. Five minutes in the spreadsheet beforehand saves a merge afterwards.',
      },
      {
        kind: 'p',
        text: 'The rest of the wizard behaves exactly as [Import from CSV](/help/import) describes — Upload, Map columns, Review, Import, and nothing written until the last step. District columns ride along with an ordinary households import; there is no separate import type for them.',
      },
      {
        kind: 'callout',
        tone: 'info',
        title: 'These columns trigger no geocoding',
        text: 'Reading an area name out of a column is not an address lookup. If the rows are also brand-new addresses, those addresses still need coordinates before map pins, turf cutting and delivery routing will work, and that part is metered — see [Geocoding, boundary matching, and what each costs](/help/geocoding-and-costs). The area names themselves are usable the moment the import finishes.',
      },
    ],
  },
  {
    id: 'geocoding-and-costs',
    category: 'data',
    title: 'Geocoding, boundary matching, and what each costs',
    summary:
      'Looking up coordinates for an address counts toward your usage. Matching those coordinates to a boundary is free.',
    keywords: [
      'geocode',
      'geocoding',
      'coordinates',
      'lat lng',
      'pending',
      'locating',
      'daily limit',
      'budget',
      'cost',
      'quota',
      'address problem',
      'not geocoded',
      'map pin',
      'daily budget',
      'waiting',
    ],
    related: ['households', 'district-boundaries', 'import', 'importing-districts'],
    blocks: [
      {
        kind: 'p',
        text: '**Geocoding** converts a street address into coordinates. The provider charges per address, so pplCRM tracks each lookup. **Boundary matching** uses coordinates already in your workspace to identify the areas that contain the address. It’s free and doesn’t count toward your usage.',
      },
      { kind: 'h2', id: 'free', text: 'What never costs anything' },
      {
        kind: 'list',
        items: [
          'Adding, drawing, reshaping, renaming or deleting a **boundary map**. Every one of these only re-reads coordinates already on file. No address is sent anywhere.',
          'Uploading a GeoJSON file.',
          'Re-matching every household in the workspace against a map you just changed.',
          'Importing district, ward or precinct **names** from a CSV column. See [Import district, ward and precinct columns](/help/importing-districts).',
          'Deleting a boundary set and adding it back.',
        ],
      },
      {
        kind: 'p',
        text: 'So you can redraw a ward map as many times as it takes to get it right. It costs exactly the same as not redrawing it.',
      },
      { kind: 'h2', id: 'costs', text: 'What does cost, and how it is metered' },
      {
        kind: 'p',
        text: 'One thing costs money: finding the coordinates for an address this workspace has not looked up before.',
      },
      {
        kind: 'list',
        items: [
          '**You add or edit one household in the app** — looked up right away, normally within a minute. One address, one lookup.',
          '**You import a file** — never during the import, whatever its size. The import finishes without a single lookup: rows are saved and marked as waiting, and the lookups start straight away. Anything beyond the daily limit carries over to the following days, because each lookup costs money.',
          '**An address this workspace has looked up before** — free. The answer is remembered, including the answer “there is no such address”, so re-importing the same file, or importing one that overlaps something you loaded last month, costs nothing. It stays remembered even if you delete the household and add it back.',
        ],
      },
      {
        kind: 'p',
        text: 'There are two daily limits on lookups: one for each workspace, and one for all workspaces on pplCRM together. They count lookups, not imports, so splitting a large file into several small ones makes no difference. A day runs from midnight to midnight UTC. When either limit is used up, the remaining addresses wait and are looked up automatically on a later day. Every workspace with waiting addresses gets its turn, so one very large import does not hold up everyone else. Nothing is dropped and no import is rejected.',
      },
      { kind: 'h2', id: 'chips', text: 'What the status chip on a household means' },
      {
        kind: 'list',
        items: [
          '**Located** — coordinates are on file. The map pin is set, boundary areas are matched, and the household can be cut into a turf or routed for a delivery.',
          '**Locating…** — waiting for a lookup. The household record itself is complete and saved; the only things missing are its pin and the boundary areas that depend on it. A single edit usually clears within a minute or two. Imported rows start clearing as soon as the import lands, and a very large import is spread across several days on purpose — a file of tens of thousands of addresses may not all be located on the first day.',
          '**Waiting: daily limit** — today’s lookups are used up, so this address is looked up automatically on a later day. The household page shows this. Other lists show **Locating…** for the same address.',
          '**Address problem** — the address is incomplete, could not be found, or could not be looked up after several tries over a number of hours. Open **Edit**, correct it and save; that queues a fresh lookup. If the address is already right, change any other field, such as the notes, and save. An address that could not be found is remembered too, so leaving it alone does not keep costing you anything.',
          '**Not geocoded** — geocoding is a **Movement** feature and this workspace is on a lower plan. The address is saved and perfectly usable; it was simply never sent for a lookup. Addresses still waiting when a workspace moves to a lower plan also change to this. When the workspace moves up to Movement, these addresses are looked up automatically, within the daily limits. See [Settings and configuration](/help/settings) for what each plan includes.',
        ],
      },
      {
        kind: 'callout',
        tone: 'info',
        title: 'Turfs and routes use located households only',
        text: 'Turf cutting and delivery routing only use households that have been located. Addresses still on **Locating…** are counted and reported in the preview, never silently dropped — and once they resolve, **Refresh doors from list** on a turf brings the newly located doors in. See [Canvassing](/help/canvassing).',
      },
      {
        kind: 'callout',
        tone: 'tip',
        title: 'Already have the area names? You do not have to wait',
        text: 'Boundary areas normally arrive from matching, which needs coordinates first. But if your file already names each row’s ward or precinct, those names are written at import with no lookup involved — so filtering, counting, lists and exports by area work straight away, even while the map pins are still catching up. Turf cutting is the exception: it builds walk lists from located doors, so it still waits for coordinates.',
      },
    ],
  },
];
