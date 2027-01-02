import { ADDRESS_DATA_CREDITS } from '../../geo/address-data-credits';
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
          'For people: a **Company** column links each person to a company, creating the company if no existing one matches its name. Addresses do the same for households. A row that names a town or postal code but no street gives a new person a household of their own. A **Tags** column applies its comma-separated tags to just that person.',
          'Each file must be **50 MB** or smaller. Check the upload screen for your plan’s row limit. Split larger files into batches. If you exceed the row limit, no records are saved. Small files are rejected during upload. For large files, check import history for the failed import, row count and limit.',
          'For companies and tasks the wizard needs a mapped **name** column. Rows without one are skipped. For households, rows matching an address you already have (or repeated in the file) are skipped, unless the address has no street, and with the Campaign add-on new addresses are queued for geocoding — see [Geocoding, boundary matching, and what each costs](/help/geocoding-and-costs) for when that finishes, and for how it works on Movement.',
          'In a households file every row needs an address. A row with only a phone number or notes is skipped.',
          'A households file that already names each row’s district, ward or precinct can bring those in too, with no lookup and no cost. See [Import district, ward and precinct columns](/help/importing-districts).',
          'A CSV saved from Excel works as it is, both as “CSV UTF-8” and as plain “CSV”.',
          'Your own [custom fields](/help/custom-fields) are offered as fields for people. A column with the same name as a field is matched to it. Write dates year first, such as 2026-05-31, and a dropdown value exactly as one of its choices. A value that does not fit is left out, and the rest of the row is imported.',
          'When two columns have the same heading, or are matched to the same field, the first one with a value in the row is used.',
        ],
      },
      { kind: 'h2', id: 'steps', text: 'The four steps' },
      {
        kind: 'steps',
        items: [
          {
            title: 'Upload',
            detail:
              'Drop the file or browse to it — up to 50 MB, and up to your workspace’s per-file row limit, which this step states. Most files show their full row and column counts right away. A large file (over about 2 MB) shows a preview of its first rows instead, enough to set up the mapping; the exact totals are counted while the import runs. The Free plan holds up to **10,000 contacts**: a people import that would go over that is stopped before anything is saved. Rows that match someone you already have don’t count.',
          },
          {
            title: 'Map columns',
            detail:
              'Each column gets a best-guess field match. Review and correct it. Anything left unmapped shows a “Skipped” chip and is left out.',
          },
          {
            title: 'Review',
            detail:
              'For people, choose how to handle matching email addresses. **Merge** fills blank fields without replacing existing values, and gives a person with no address the one in the file; **skip** omits matches and **import as new anyway** creates separate records. The same choice applies to a row that repeats the email address of an earlier row in the file, so two people who share an address become one person when you merge; the list of reasons after the import names them. For large files, check the completion summary for matches. Invalid addresses are omitted. Rows with no other data are skipped and counted. If the file has email addresses, answer whether these people agreed to get email from you (see **Subscribe the people you import** below). You can add people to a list and apply comma-separated tags to people or households. The list cannot have the name of a smart list or a household list. A task whose assignee matches nobody, or a name that several people share, is imported without an assignee; use a full name or an email address. For other record types, review the totals and reasons for skipped rows.',
          },
          {
            title: 'Import',
            detail:
              'Check the totals and select **Import N people** (or companies, households or tasks). The page shows how many rows are done. You can leave it during import. Check import history or the Activity log for the result. If you stay, choose **View imported people** (which shows only the people of this import), **Import another file** or **Back to import history** when it finishes. An import that takes more than two minutes says so and continues. Do not import the same file again while it runs: its rows could be added twice. If an import fails, the page keeps the file and your choices so that you can try again, and it asks before you leave.',
          },
        ],
      },
      { kind: 'h2', id: 'subscribe', text: 'Subscribe the people you import' },
      {
        kind: 'p',
        text: 'Imported people are contacts only, unless you say otherwise. They don’t get your newsletters and don’t count towards your price. On the **Review** step, pplCRM asks: **Did these people agree to get email from you?**',
      },
      {
        kind: 'list',
        items: [
          'Keep **No, or I’m not sure** to import them as contacts only. You can import the same file again later, with **Merge** chosen, to subscribe them.',
          'Choose **Yes, all of them** only when everyone in the file agreed, for example when you move your subscribers from another newsletter service. Tick the box to confirm it. We record your name and the time, and the people are subscribed in the campaign you are working in.',
          'Before you import, you see how many subscribers the file adds and whether your price goes up. On the Free plan, a file that would bring you over **1,000 email subscribers** can’t subscribe people: upgrade, or import them as contacts only.',
          'People who unsubscribed before stay unsubscribed. People marked **Do not contact** and rows skipped as duplicates aren’t subscribed either.',
          'Automations that start when someone subscribes don’t start for imported people.',
        ],
      },
      { kind: 'h2', id: 'after', text: 'After the import' },
      {
        kind: 'list',
        items: [
          'Spot-check a few records against the source file.',
          'If you chose "import as new anyway" for any matched duplicates, run the [Duplicates](/duplicates) finder to reconcile them when convenient.',
          'The import history row shows what type each import was and keeps the original file downloadable for 90 days — by the person who ran the import and by admins and owners, who are also the only people who can delete it; every import type records a reason for each skipped row, and a download link for those reasons appears whenever an import has skipped rows, rows lost to a chunk error, people merged into an earlier row of the file, or tasks imported without the status, priority, due date or assignee in the file. The row numbers are the rows of your file, not counting the header.',
          'An import or export that fails shows a short plain reason in its row. If the cause was a fault on our side, the row says so in general terms; run it again, and contact support if it keeps failing.',
          'An import belongs to the campaign you are working in, and so does a new list that it creates: for administrators and owners, the campaign selected under [Workspace → Campaigns](/workspace/campaigns). If the imported people also have records in a campaign you cannot open, the delete dialog says so without naming it, and its counts cover only your own campaign.',
          'Deleting an import can optionally delete the people it created. A person you have since merged with someone who did not come from that import is kept. The dialog lists what else those people carry (gifts, receipts, event registrations, subscriptions). An issued tax receipt does not stop the delete: the receipt is kept, with the donor’s name and address as issued. The delete is refused while any of them has a monthly gift that is still running, because their card would still be charged. If you also delete the households, one where somebody from outside the import lives is kept. If any of the deleted people were volunteers, their Canvass Companion access ends at once.',
        ],
      },
      { kind: 'h2', id: 'email-checkup', text: 'Email check-up' },
      {
        kind: 'p',
        text: 'When you import people, pplCRM checks whether each email domain can receive mail and whether it belongs to a known disposable email service. These checks run without a third-party validation service.',
      },
      {
        kind: 'list',
        items: [
          '**Suppressed addresses** stay on the contact but won’t receive newsletters or automated emails. This happens if the domain fails either check.',
          '**Unverified addresses** stay on the record if a DNS lookup times out. Shared addresses such as `info@` and `admin@` aren’t suppressed just because they’re shared.',
          '**Likely typos** such as `name@gmial.com` are flagged for review. The import won’t change them.',
        ],
      },
      {
        kind: 'p',
        text: 'The completion email lists totals for checked, valid and suppressed addresses, likely typos and shared role addresses.',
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
        text: 'Look for **Export CSV** on supported grids such as People, Households, Lists and Donations. Where available, select specific rows before exporting. With filters on, the file holds only the rows that match them. Review the columns in your file. A CSV is not a complete workspace backup.',
      },
      {
        kind: 'p',
        text: 'A file that downloads straight from a grid holds the columns the grid is showing. Hidden columns are left out. For People and Households, the parts of a name and an address (first name, last name, street, city and so on) are written in columns of their own beside the **Name**, **Address** or **Household** column. In every grid export, text that starts with =, +, - or @ (a phone number such as +1 416 555 0100, for example) gets an apostrophe in front, so a spreadsheet shows it as text and does not run it as a formula. Names with accents, such as Zoë, open correctly in Excel, and an exported file can be imported again as it is: the import takes that apostrophe off, and uses the separate parts of the name and address.',
      },
      {
        kind: 'p',
        text: 'An export of [Donations](/donations) is always prepared in the background and has a fixed set of columns for bookkeeping. See **Export gifts for bookkeeping** in [Donations and pledges](/help/donations). The same article explains the file for QuickBooks.',
      },
      { kind: 'h2', id: 'exports-page', text: 'The Exports tab' },
      {
        kind: 'p',
        text: 'Large exports run in the background. Find their status under **Import / export → Exports**. The status updates by itself, and the email you get when the file is ready links to this tab. Download the file when it is ready. A small export that downloaded directly to your browser may only have a history entry.',
      },
      {
        kind: 'p',
        text: 'The tab lists everyone’s exports so the workspace can see what has been extracted, but the file itself is yours: you can download or delete an export you requested, and organization admins and owners can download or delete any of them. A colleague’s export shows **Owner only** where the download and delete buttons would be, with their name in the **By** column, so you can see the export exists without being offered a button that would be refused. After 30 days the file is deleted and its row leaves the list; the Activity log entry stays. Exporting the workspace **user list** is limited to admins and owners, and the file leaves out deleted users.',
      },
      {
        kind: 'callout',
        tone: 'tip',
        title: 'Choose which records to export',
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
              'Each pair is marked **High confidence** or **Possible match**. Check why the records matched, such as a shared email address, then compare the two records. The records of people, households and companies are compared in the same table. On a phone, each value of one record stands directly under the same value of the other. The line under the table names each value that the merge would delete, such as a different home phone or different notes.',
          },
          {
            title: 'Decide whether to merge',
            detail:
              'Check which record you’re keeping before you confirm. pplCRM fills in blank fields from the other record and preserves existing values. If the records belong to different people, households or companies, select **Not duplicates**. You won’t see that pair again. If you chose it by mistake, select **Undo** in the message that appears.',
          },
        ],
      },
      { kind: 'h2', id: 'several', text: 'Handle several pairs at once' },
      {
        kind: 'p',
        text: 'Tick the pairs, or tick **Select all on this page**. **Not duplicates** takes all of them out of the list. **Merge selected** merges them one after the other, after a question that names the number. The page then says how many were merged. A pair that could not be merged stays in the list.',
      },
      {
        kind: 'p',
        text: 'Some pairs are left out of **Merge selected**, because you have to decide them yourself: pairs where a merge would delete a value (two different phone numbers for one household, for example), groups of more than two records, two people with different households, and two people who both have a volunteer record.',
      },
      {
        kind: 'callout',
        tone: 'warning',
        title: 'Merges are permanent',
        text: 'The duplicate record is removed for good. The confirmation names both records so you know exactly what is merging into what. When unsure, open both profiles first.',
      },
      {
        kind: 'p',
        text: 'If both people are registered for the same event or signed up for the same volunteer shift, the merged person has one entry. An attended entry is kept before an active one, and an active one before a no-show or a cancelled one. Notes from both entries are kept.',
      },
      {
        kind: 'p',
        text: 'If the two people live at different addresses, the merged person stays at the kept record’s address. If the kept record has no address, the merged person takes the removed record’s. The other household is removed if nobody lives there any more, unless it has delivery requests, a place in a turf, door knocks or a do-not-contact mark.',
      },
      {
        kind: 'p',
        text: 'Contact details, notes, volunteer and staff status, the deceased date, social profiles, [custom fields](/help/custom-fields) and the assigned teammate work the same way. A value on the kept record stays, and a blank one is filled from the removed record. If two people have different email addresses or mobile numbers, the removed record’s becomes the secondary email or the home phone when that field is free. A household has one phone number and a company has one email and one phone number, so a second one is deleted. The page names every value that will be deleted.',
      },
      {
        kind: 'p',
        text: 'If both people have a support level or a voting status in the same campaign, the kept record’s value stays. Where the kept record has none, the merged person gets the value from the removed record.',
      },
      {
        kind: 'p',
        text: 'If you had already run the year-end documents, merging two donors can cancel their giving summaries, because a summary must list the gifts of both. Run the year again to write a new one. Official tax receipts are never cancelled by a merge. See [Donation receipts and giving statements](/help/donation-receipts).',
      },
      {
        kind: 'p',
        text: 'If one of two households is marked **Do not contact**, the merged household is too, and everyone from the other household gets the mark as well. When a merge gives a household a new address, its place on the map is updated too. If both households have an open request for a yard sign or a flyer, the kept household’s request stays open and the other one is declined. If the declined request was out for delivery, the kept request takes its place, unless it is out for delivery itself.',
      },
      {
        kind: 'p',
        text: 'To merge records from a grid, select exactly two rows and click **Merge** in the bulk action bar. See [Selection, bulk actions, and merging](/help/bulk-actions).',
      },
      {
        kind: 'callout',
        tone: 'warning',
        title: 'Merging two volunteers keeps only one volunteer record',
        text: 'If both people have a Companion volunteer record, the confirmation warns you that only the volunteer record linked to the profile you keep will remain. Phones signed in to the removed record lose access. If you remove the approved record, the volunteer must verify a new code and get administrator approval again before canvassing or making deliveries. See [Approvals](/help/volunteer-access).',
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
        text: 'If your voter file already lists districts or precincts, map those columns when importing households. You can use the names to filter records without a boundary file or address lookups. This works on every plan.',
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
        text: 'If you already have a published, uploaded or drawn map for the same office, your campaign’s main area column keeps using that map. The imported names get a column of their own.',
      },
      {
        kind: 'p',
        text: 'What you get from imported names, immediately: filter and sort [Households](/households) by area, count doors per area, build a smart [list](/lists) like “everyone in precinct 12”, and export by area. Turf cutting uses these areas as its boundaries too, but it also needs each door’s coordinates — see the geocoding note below.',
      },
      {
        kind: 'p',
        text: 'Imported names don’t include boundary lines. If you add a household by hand or through a form, its district stays blank until you import a value for it. To assign new households by location, add, upload or draw a boundary map, which needs the **Movement** plan or the **Campaign add-on**.',
      },
      {
        kind: 'callout',
        tone: 'tip',
        title: 'Tidy the column before you import, not after',
        text: 'Area names are matched as plain text, so `Ward 3`, `WARD 3` and `3` are three different areas. A file that spells the same ward two ways produces two areas where you wanted one. Five minutes in the spreadsheet beforehand saves a merge afterwards.',
      },
      {
        kind: 'p',
        text: 'Choose **Households** in the [CSV import wizard](/help/import). Upload the file, map the district columns with the other fields and review the results. No records are saved until you select **Import**.',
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
      'Looking up coordinates for an address counts toward your usage. Matching those coordinates to a boundary doesn’t.',
    keywords: [
      'geocode',
      'geocoding',
      'coordinates',
      'lat lng',
      'pending',
      'locating',
      'daily limit',
      'lookup limit',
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
        text: '**Geocoding** converts a street address into coordinates. The provider charges per address, so pplCRM tracks each lookup. **Boundary matching** uses coordinates already in your workspace to identify the areas that contain the address. It doesn’t count toward your usage. Both come with the **Movement** plan or the **Campaign add-on**.',
      },
      { kind: 'h2', id: 'when', text: 'When an address is looked up' },
      {
        kind: 'list',
        items: [
          '**With the Campaign add-on**, every new or changed address is looked up in the background, because canvassing and deliveries need the whole list on the map.',
          '**On Movement without the add-on**, every new or changed address is first checked against our [free address files](/help/address-sources), in the background and without a lookup. An address that is not there, or only roughly, is looked up the first time someone who can edit records opens the household’s page. The pin and the areas then appear there, normally within a minute, and are saved for everyone. Importing or editing uses no lookups, so your monthly lookups go to the households you work with.',
        ],
      },
      {
        kind: 'callout',
        tone: 'info',
        title: 'Filtering by riding or ward on Movement',
        text: 'Without the add-on, a filter or a list by area finds only the households already on the map, or whose import file named the area. In Ontario our free address files put many of them there after an import. Opening a household puts it on the map too. To cover everyone, [import the area names](/help/importing-districts) with your file.',
      },
      { kind: 'h2', id: 'free', text: 'Boundary changes and imports that use no lookups' },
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
        text: 'For example, redrawing a ward boundary uses the coordinates already on file. It won’t count towards your daily lookup limit.',
      },
      { kind: 'h2', id: 'costs', text: 'How geocoding usage is counted' },
      {
        kind: 'p',
        text: 'One thing uses a lookup: finding the coordinates of an address that is not in our address files and that this workspace has not looked up before.',
      },
      {
        kind: 'list',
        items: [
          '**An address in our official address files** uses no lookup. We keep these files for many cities and counties in Ontario. See [Where address locations come from](/help/address-sources).',
          '**You add or edit one household in the app** — one address, at most one lookup. With the Campaign add-on it starts right away. On Movement alone it starts when someone opens the household, if our free files do not have the address.',
          '**When you import a file** with the Campaign add-on, the addresses are saved first and marked as waiting. The lookups start as soon as the import finishes. Addresses over the limit stay in the queue.',
          '**An address this workspace has looked up before** — free. The answer is remembered, including the answer “there is no such address”, so re-importing the same file, or importing one that overlaps something you loaded last month, costs nothing. It stays remembered even if you delete the household and add it back.',
        ],
      },
      {
        kind: 'p',
        text: '**Movement** includes **500 lookups in a calendar month**, and the **Campaign add-on** adds **10,000**. There are also two daily limits: one for each workspace, and one for all workspaces on pplCRM together. All three count lookups, not imports, so splitting a large file into several small ones makes no difference. Days and months start at midnight UTC. When a limit is used up, addresses in our official files are still located. The others wait and are looked up automatically once it starts again: the next day, or on the first of the next month. If you get the Campaign add-on before then, lookups that wait for the next month start right away. Every workspace with waiting addresses gets its turn, so one very large import does not hold up everyone else. Nothing is dropped and no import is rejected.',
      },
      { kind: 'h2', id: 'chips', text: 'Household location status' },
      {
        kind: 'list',
        items: [
          '**Located** — coordinates are on file. The map pin is set, boundary areas are matched, and the household can be cut into a turf or routed for a delivery.',
          '**Approximate location** — the pin is near the address, not at the exact door. Its riding and ward are filled in, so filters and lists by area include it. Within about a kilometre of a border the area is marked **(not confirmed)** on the household and person pages, because the address could be on the other side. Turfs and delivery routes leave the household out: the pin could send someone to the wrong place. On Movement, opening the household looks for the exact position. See [Where address locations come from](/help/address-sources).',
          '**Locating…** — waiting for a lookup. The household record itself is complete and saved; the only things missing are its pin and the boundary areas that depend on it. A single edit usually clears within a minute or two. Imported rows start clearing as soon as the import lands, and a very large import is spread across several days on purpose — a file of tens of thousands of addresses may not all be located on the first day.',
          '**Waiting: lookup limit** — the lookups for today or for this month are used up, so this address is looked up automatically on a later day. The household page and the delivery requests list both show this.',
          '**Address problem** — the address is incomplete, could not be found, or could not be looked up after several tries over a number of hours. If the address is wrong, open **Edit**, correct it and save; that queues a fresh lookup. If it is already right, press **Try again** beside the status, on the household page or in the delivery requests list. The address then shows as waiting. Each try counts towards the limits, and Viewers do not see the button. An address that could not be found is remembered, so leaving it alone does not keep costing you anything.',
          '**Not geocoded** — the address is saved and perfectly usable; it is not in our free address files and was never sent for a lookup. On **Movement** without the add-on, open the household to look it up. On a plan without address lookups it stays this way. When the workspace gets the **Campaign add-on**, these addresses are looked up automatically, within the limits. When you remove the add-on, addresses that are still waiting change back to this. See [Settings and configuration](/help/settings) for what each plan includes.',
        ],
      },
      {
        kind: 'callout',
        tone: 'info',
        title: 'Turfs and routes use located households only',
        text: 'Turf cutting and delivery routing only use households that have been located exactly, so not those with an **Approximate location**. Addresses still on **Locating…** are counted and reported in the preview, never silently dropped — and once they resolve, **Refresh doors from list** on a turf brings the newly located doors in. See [Canvassing](/help/canvassing).',
      },
      {
        kind: 'callout',
        tone: 'tip',
        title: 'Import area names from a file',
        text: 'Boundary areas normally come from matching, which needs coordinates first. But if your file already names each row’s ward or precinct, those names are written at import with no lookup involved — so filtering, counting, lists and exports by area work straight away, even while the map pins are still catching up. Turf cutting is the exception: it builds walk lists from located doors, so it still waits for coordinates.',
      },
    ],
  },
  {
    id: 'address-sources',
    category: 'data',
    title: 'Where address locations come from',
    summary:
      'The address files we check before Google, what “Approximate location” means, and who publishes the files.',
    keywords: [
      'geocoding',
      'coordinates',
      'approximate',
      'pin',
      'open data',
      'licence',
      'attribution',
      'Statistics Canada',
      'Google',
      'Ontario',
    ],
    blocks: [
      {
        kind: 'p',
        text: 'To put a household on the map, pplCRM needs the coordinates of its address. It looks in three places, in this order.',
      },
      {
        kind: 'steps',
        items: [
          {
            title: 'Official city and county address files',
            detail:
              'We keep copies on our own servers. An address found here uses none of your address lookups and is not sent to Google. The number, street and town or postal code must all match. If an address could be in more than one place, we go on to the next step. Where a county writes the town differently from the people who live there, Statistics Canada’s register tells us which one is meant.',
          },
          {
            title: 'Google',
            detail: 'For every other address, including all addresses outside Ontario. This uses one address lookup.',
          },
          {
            title: 'Statistics Canada’s address register',
            detail:
              'When Google does not know an Ontario address, or has not been asked yet: on Movement until someone opens the household, and while an address waits because your lookups are used up. These positions can be some way from the door, especially in the country, so the household shows **Approximate location**. It counts for ridings and wards, but not for turfs and delivery routes. An exact position replaces it later if Google has one.',
          },
        ],
      },
      {
        kind: 'callout',
        tone: 'info',
        title: 'Which plans look up addresses',
        text: 'Movement and the Campaign add-on. [Geocoding, boundary matching, and what each costs](/help/geocoding-and-costs) explains when a lookup starts and what the limits are.',
      },
      { kind: 'h2', id: 'publishers', text: 'Who publishes the files' },
      {
        kind: 'p',
        text: 'Some of these files may not be in use yet. We changed them to fit our search. The publishers do not endorse pplCRM and do not guarantee that their files are correct.',
      },
      {
        kind: 'list',
        items: ADDRESS_DATA_CREDITS.map(
          ({ name, attribution, licenceUrl }) => `**${name}**: ${attribution}. Licence: \`${licenceUrl}\``,
        ),
      },
    ],
  },
];
