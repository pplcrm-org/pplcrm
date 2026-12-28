import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { encodeDateArrivesConfig } from '../../../../../../libs/common/src';
import {
  addCaller,
  addCampaign,
  createCampaignWorkspace,
  deleteWorkspace,
  fillCampaign,
  type Caller,
  type CampaignRecords,
  type CampaignWorkspace,
} from '../../lib/test-utils/campaign-workspace';
import { trpcRouter } from '../trpc';

/**
 * A list named by an automation follows the campaign of the caller: somebody who belongs to one
 * campaign names the lists of that campaign only. Automations themselves belong to the whole workspace.
 */
let w: CampaignWorkspace;
let editor: Caller;
let x: CampaignRecords;
let y: CampaignRecords;

const api = (caller: Caller) =>
  trpcRouter.createCaller({
    auth: { tenant_id: w.tenantId, user_id: caller.id, session_id: caller.session },
  } as any);

const addToList = (list_id: string) => ({ kind: 'add_to_list' as const, config: { list_id, list_name: 'A list' } });
const joins = (list_id: string) => ({ trigger_type: 'list_joined' as const, trigger_event_id: list_id });
const dateOf = (campaign: CampaignRecords, list_id: string) => ({
  trigger_type: 'date_arrives' as const,
  trigger_event_id: encodeDateArrivesConfig({ days_before: 3, campaign_id: campaign.campaign, list_id }),
});
const submitted = (form_id: string) => ({ trigger_type: 'web_form_submitted' as const, trigger_event_id: form_id });
const registered = (event_id: string) => ({ trigger_type: 'event_registered' as const, trigger_event_id: event_id });
const OUTSIDE = { code: 'NOT_FOUND' };

describe('the lists an automation names', () => {
  beforeAll(async () => {
    w = await createCampaignWorkspace();
    x = await fillCampaign(w, await addCampaign(w));
    y = await fillCampaign(w, await addCampaign(w));
    editor = await addCaller(w.tenantId, 'user', x.campaign);
  }, 60_000);
  afterAll(() => deleteWorkspace(w.tenantId), 60_000);

  const automations = async (): Promise<number> => (await api(w.admin).workflows.list()).rows.length;

  it('a new automation cannot name the list of another campaign, in a trigger or in a step', async () => {
    const before = await automations();
    for (const workflow of [joins(y.list), dateOf(x, y.list)]) {
      await expect(api(editor).workflows.create({ name: 'Trigger', ...workflow })).rejects.toMatchObject(OUTSIDE);
      await expect(
        api(editor).workflows.addWithSteps({ workflow: { name: 'Trigger', ...workflow }, steps: [] }),
      ).rejects.toMatchObject(OUTSIDE);
    }
    await expect(
      api(editor).workflows.addWithSteps({ workflow: { name: 'Step' }, steps: [addToList(y.list)] }),
    ).rejects.toMatchObject(OUTSIDE);
    expect(await automations()).toBe(before);
  });

  it('an automation cannot be changed to name the list of another campaign', async () => {
    const id = w.shared.workflow;
    await expect(api(editor).workflows.update({ id, data: joins(y.list) })).rejects.toMatchObject(OUTSIDE);
    await expect(api(editor).workflows.update({ id, data: dateOf(x, y.list) })).rejects.toMatchObject(OUTSIDE);
    await expect(api(editor).workflows.saveSteps({ workflowId: id, steps: [addToList(y.list)] })).rejects.toMatchObject(
      OUTSIDE,
    );
    await expect(
      api(editor).workflows.updateWithSteps({ workflowId: id, workflow: joins(y.list), steps: [] }),
    ).rejects.toMatchObject(OUTSIDE);
    await expect(
      api(editor).workflows.updateWithSteps({ workflowId: id, workflow: {}, steps: [addToList(y.list)] }),
    ).rejects.toMatchObject(OUTSIDE);

    const stored = await api(w.admin).workflows.getById(id);
    expect(stored).toMatchObject({ trigger_type: 'manual', trigger_event_id: null });
    expect(await api(w.admin).workflows.getSteps(id)).toEqual([]);
  });

  it.each([
    ['the form of another campaign', () => submitted(y.form)],
    ['the event of another campaign', () => registered(y.event)],
    ['the end date of another campaign', () => dateOf(y, x.list)],
  ])('an automation cannot be started by %s', async (_name, trigger) => {
    const before = await automations();
    await expect(api(editor).workflows.create({ name: 'Trigger', ...trigger() })).rejects.toMatchObject(OUTSIDE);
    await expect(
      api(editor).workflows.addWithSteps({ workflow: { name: 'Trigger', ...trigger() }, steps: [] }),
    ).rejects.toMatchObject(OUTSIDE);
    expect(await automations()).toBe(before);

    const id = w.shared.workflow;
    await expect(api(editor).workflows.update({ id, data: trigger() })).rejects.toMatchObject(OUTSIDE);
    await expect(
      api(editor).workflows.updateWithSteps({ workflowId: id, workflow: trigger(), steps: [] }),
    ).rejects.toMatchObject(OUTSIDE);
    expect(await api(w.admin).workflows.getById(id)).toMatchObject({ trigger_type: 'manual', trigger_event_id: null });
  });

  it.each([
    ['the form', () => submitted(x.form)],
    ['the event', () => registered(x.event)],
    ['the end date', () => dateOf(x, x.list)],
    ['any form', () => ({ trigger_type: 'web_form_submitted' as const, trigger_event_id: null })],
  ])('control: %s of their own campaign can start an automation', async (_name, trigger) => {
    const { id } = await api(editor).workflows.create({ name: 'Own trigger', ...trigger() });
    expect(await api(w.admin).workflows.getById(String(id))).toMatchObject(trigger());
  });

  it.each([
    ['form', () => submitted(y.form)],
    ['event', () => registered(y.event)],
    ['end date', () => dateOf(y, y.list)],
  ])('control: an Owner names the %s of any campaign, and an Editor can then save it again', async (_name, trigger) => {
    const { id } = await api(w.admin).workflows.create({ name: 'Any trigger', ...trigger() });
    await api(editor).workflows.update({ id: String(id), data: { name: 'Any trigger, renamed', ...trigger() } });
    expect(await api(w.admin).workflows.getById(String(id))).toMatchObject({
      name: 'Any trigger, renamed',
      ...trigger(),
    });
  });

  it('control: the list of their own campaign can be named', async () => {
    const { id } = await api(editor).workflows.addWithSteps({
      workflow: { name: 'Own lists', ...joins(x.list) },
      steps: [addToList(x.list)],
    });
    await api(editor).workflows.update({ id, data: dateOf(x, x.list) });
    expect(await api(editor).workflows.getSteps(id)).toMatchObject([{ config: { list_id: x.list } }]);
  });

  it('control: an Owner names the list of any campaign, and an Editor can then save that automation again', async () => {
    const { id } = await api(w.admin).workflows.addWithSteps({
      workflow: { name: 'Any list', ...joins(y.list) },
      steps: [addToList(y.list)],
    });
    await api(editor).workflows.updateWithSteps({
      workflowId: id,
      workflow: { name: 'Any list, renamed', ...joins(y.list) },
      steps: [addToList(y.list), addToList(x.list)],
    });
    expect(await api(w.admin).workflows.getById(id)).toMatchObject({
      name: 'Any list, renamed',
      trigger_event_id: y.list,
    });
    expect(await api(w.admin).workflows.getSteps(id)).toHaveLength(2);
  });
});
