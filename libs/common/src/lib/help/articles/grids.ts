import type { HelpArticle } from '../help-types';

export const GRIDS_ARTICLES: HelpArticle[] = [
  {
    id: 'grid-basics',
    category: 'grids',
    title: 'Working in grids',
    summary: 'Edit cells, select rows and move around a grid with your keyboard.',
    keywords: ['grid', 'table', 'columns', 'rows', 'inline edit', 'undo', 'redo', 'refresh', 'resize', 'archive'],
    related: ['filters', 'bulk-actions', 'import', 'export'],
    blocks: [
      {
        kind: 'p',
        text: 'The People, Households, Companies and Donations grids use the same toolbar. You select rows the same way in each grid. Tasks have their own list and board; see [Tasks: list and board](/help/tasks).',
      },
      { kind: 'h2', id: 'toolbar', text: 'The toolbar, left to right' },
      {
        kind: 'list',
        items: [
          '**Refresh**: reload the grid without touching your filters.',
          '**Undo / Redo**: reverse or restore an edit you made in the grid.',
          '**Import CSV / Export CSV**: see [Import from CSV](/help/import) and [Export your data](/help/export).',
          '**Tag, issue, and list filters**: narrow to matching rows; see [Filters and the query builder](/help/filters).',
          '**Advanced filters and the query builder**: per-column conditions or full and/or logic.',
          '**Columns**: choose which columns are visible.',
          '**Archive** (where available): switch between active and archived records.',
          '**New {record}** ("New person", "New household", …): the solid button at the far right creates a record of this type.',
        ],
      },
      { kind: 'h2', id: 'open-detail', text: 'Opening records' },
      {
        kind: 'p',
        text: 'Click a name in the first column to open the record. Use the arrows to move through the filtered results. The breadcrumb takes you back to the same page and scroll position with your filters intact.',
      },
      {
        kind: 'p',
        text: 'To use the keyboard, press `Tab` to reach a name and `Enter` to open the record. Press `Tab` to reach a column heading and `Enter` to sort by it. The arrow keys move between cells. `Enter` edits a cell or saves the edit, and `Esc` cancels it.',
      },
      { kind: 'h2', id: 'inline-edit', text: 'Edit without leaving the grid' },
      {
        kind: 'steps',
        items: [
          { title: 'Click an editable cell', detail: 'Or move to it with the arrow keys and press `Enter`.' },
          {
            title: 'Change the value and confirm',
            detail: 'The cell flashes green when the change is saved.',
          },
          {
            title: 'Change your mind?',
            detail:
              'The toolbar’s undo arrow reverses your last inline edit, including tags and issues; redo brings it back. Your search, filters, sort and page stay as they are.',
          },
        ],
      },
      {
        kind: 'callout',
        tone: 'info',
        title: 'Cell not editable?',
        text: 'Some fields can only be edited on the full record. Calculated values are read-only.',
      },
      { kind: 'h2', id: 'columns', text: 'Choose which columns to show' },
      {
        kind: 'list',
        items: [
          'Open **Columns** and uncheck the fields you want to hide.',
          'Drag a column edge to resize it.',
          'Drag a column heading to move the column, or open the menu in the heading and select **Move left** or **Move right**.',
          'On [People](/people), tags are shown and notes are hidden until you change the columns. The columns you choose are remembered in this browser.',
          'On a phone, the name stays in view when you scroll the grid sideways.',
          'If you see “No people match” with your search or filters, select the button under it to clear them and see the full grid.',
          'If you see “We couldn’t load” in place of the rows, select **Try again**. Your records have not changed.',
        ],
      },
    ],
  },
  {
    id: 'filters',
    category: 'grids',
    title: 'Filters and the query builder',
    summary: 'Filter by tag or combine several conditions using AND and OR.',
    keywords: [
      'filter',
      'query builder',
      'advanced filter',
      'chips',
      'conditions',
      'segment',
      'and or',
      'narrow',
      'share',
      'bookmark',
    ],
    related: ['grid-basics', 'lists', 'tags-issues', 'search'],
    blocks: [
      {
        kind: 'p',
        text: 'The line above the table shows which filters are active and how many rows match. Select **Add filter**, **Tags**, **Issues** or **Lists** there to add one. Remove individual filters or select **Clear all** to remove them together. On a phone, select **Filters** to see them. The number on the button is how many are active.',
      },
      { kind: 'h2', id: 'quick-filters', text: 'Filter by field, tag, issue or list' },
      {
        kind: 'list',
        items: [
          '**+ Add filter**: choose a field, an operator and a value. Remove the filter above the grid when you’re done.',
          '**Tags**: select one or more tags. A record matches if it has any of the selected tags. Remove the filter to clear the whole group.',
          '**Issues**: select one or more issues to find records that match any of them. With a tag filter as well, a record must match both.',
          '**Lists**: show only the members of one [list](/help/lists).',
        ],
      },
      {
        kind: 'p',
        text: 'On [People](/people) you can filter by name, address, email, mobile, company, support level, voting status, electoral area, your [custom fields](/help/custom-fields), and the separate address columns. On [Households](/households) you can filter by address (the **Household** column), city and electoral area. A column that is not in the list can be shown and sorted, but not filtered.',
      },
      {
        kind: 'p',
        text: 'On [Companies](/companies) you can filter by name, website, description and number of people. For **People**, choose **equals**, **more than** or **fewer than** and type a whole number, or choose **none** for companies with nobody linked to them. On [Donations](/donations) you can filter by donor, email, amount, method, date and receipt status. For the amount, type it as 50 or 50.00. The method is **Card**, **Check**, **Cash** or **Bank transfer**, and the receipt status is **Tax receipt**, **Receipt cancelled**, **Acknowledged** or **Not sent**.',
      },
      {
        kind: 'p',
        text: '**Support level** and **voting status** are picked from a list and belong to the campaign you are working in. **Is not set** finds people with no answer in that campaign. **Is set, but not** finds people with a different answer and leaves out people with none. For text columns on People, Households and Companies, **does not contain** and **does not equal** include records where the column is empty.',
      },
      {
        kind: 'p',
        text: 'In text filters on People, Households and Companies, in list rules and in the search box, `*` stands for any text: `sm*th` finds Smith and Smyth. Every other character stands for itself, `_` and `%` included.',
      },
      { kind: 'h2', id: 'advanced', text: 'Per-column filters' },
      {
        kind: 'p',
        text: 'Open **Advanced filters** to set one condition per column. A row must match all the conditions to appear. To filter a single column, open its header menu and select **Filter**. The rows update when you pause typing.',
      },
      { kind: 'h2', id: 'builder', text: 'The query builder' },
      {
        kind: 'p',
        text: 'Use the **Advanced query builder** where available to combine AND and OR conditions. For example, find people in Springfield who either donated this year or volunteer. You can use the same conditions in a [list](/help/lists) that updates automatically. Press **Apply** to use your changes, or **Cancel** to keep the query as it was.',
      },
      {
        kind: 'callout',
        tone: 'info',
        title: 'Why is one of the filter buttons disabled?',
        text: 'You can use column filters or the query builder at any one time. Clear the current filters or query to switch.',
      },
      {
        kind: 'callout',
        tone: 'tip',
        title: 'Filters follow you into records',
        text: 'Open a record from the filtered grid. The counter shows “N of M filtered”. Press `J` or `K` to move through those results in order.',
      },
      { kind: 'h2', id: 'keep', text: 'Keep, share and save your filters' },
      {
        kind: 'p',
        text: 'Your filters stay when you open a record and come back, and when you reload the page. They are also in the page’s web address. Bookmark the address to return to the same filters, or copy it to a teammate who works in the same workspace and campaign. The address can contain the names and values you filter by, so share it with care. The search text is not part of it.',
      },
      {
        kind: 'p',
        text: 'On [People](/people) and [Households](/households), select **Save as smart list** beside the filters to make a [list](/help/lists) that keeps matching them. The rules are filled in and you give the list a name. A smart list cannot store the search text, a **Lists** filter, or a filter on one single boundary map. If you use one of those, pplCRM tells you which to remove first.',
      },
    ],
  },
  {
    id: 'bulk-actions',
    category: 'grids',
    title: 'Selection, bulk actions, and merging',
    summary: 'Update several records at once or select two records to merge.',
    keywords: ['bulk', 'selection', 'select all', 'mass update', 'batch', 'clone', 'merge', 'delete many', 'bulk tag'],
    related: ['grid-basics', 'duplicates', 'export', 'tags-issues'],
    blocks: [
      {
        kind: 'p',
        text: 'Select one or more rows. The bulk action bar shows how many records you’ve selected.',
      },
      { kind: 'h2', id: 'select-all', text: 'Selecting beyond one page' },
      {
        kind: 'p',
        text: 'The checkbox at the top selects the current page. To include matches on other pages, choose **Select all N rows**. You can then untick single rows to leave them out. Check the total in the bulk action bar.',
      },
      {
        kind: 'p',
        text: 'You can select up to 50,000 rows at a time. If the bar says “The first 50,000 of N matching rows are selected”, your action applies only to those rows. Use narrower filters to work through the remaining records in batches.',
      },
      {
        kind: 'p',
        text: 'Changing the search, filters, advanced query or archive view clears the selection. Sorting, switching pages and refreshing keep it. Deleting the selected rows clears it; cancelling the delete keeps it.',
      },
      { kind: 'h2', id: 'actions', text: 'What you can do with a selection' },
      {
        kind: 'list',
        items: [
          '**Add tag** (People and Households): type a tag name and apply it to every selected row at once. As you type, pplCRM offers the tags you already have. Select one to avoid making a second tag with a slightly different name.',
          '**Remove tag** (People and Households): type or select a tag to take it off every selected row that has it. The message tells you how many had it.',
          '**Export**: save the selected rows as CSV, also those you selected on other pages. If some of them are not on the page you see, the file is prepared in the background: find it under **Import / export → Exports**.',
          '**Delete**: remove the selected rows, after a confirmation that states the count.',
          '**Add to list**: for people and households; puts the selected records on a static list, or on a new one. On the page of a static list this is **Remove from list**. See [Smart and static lists](/help/lists).',
          '**Clone**: available with exactly one row selected; duplicates it as a starting point.',
          '**Merge**: available with exactly two rows selected; combines them into one record.',
        ],
      },
      {
        kind: 'callout',
        tone: 'warning',
        title: 'Bulk delete is permanent',
        text: 'Check the record count before you confirm. You can’t undo a deletion.',
      },
      {
        kind: 'callout',
        tone: 'tip',
        title: 'Merging more than a pair?',
        text: 'Open [Duplicates](/duplicates) to compare possible matches side by side. See [Find and merge duplicates](/help/duplicates).',
      },
    ],
  },
];
