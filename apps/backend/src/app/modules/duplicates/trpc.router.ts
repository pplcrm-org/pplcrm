import { z } from 'zod';

import { MAX_PAGE_SIZE } from '../../../../../../libs/common/src';
import { authProcedure, router } from '../../../trpc';
import { DuplicatesController } from './controller';

const duplicates = new DuplicatesController();

/** The groups of one page at most. */
const GroupKeysObj = z.object({ groupKeys: z.array(z.string().trim().min(1).max(500)).min(1).max(MAX_PAGE_SIZE) });

export const DuplicatesRouter = router({
  countQueue: authProcedure.query(({ ctx }) => duplicates.countQueue(ctx.auth)),

  getSweepInfo: authProcedure.query(({ ctx }) => duplicates.getSweepInfo(ctx.auth)),

  dismissGroups: authProcedure
    .input(GroupKeysObj)
    .mutation(({ input, ctx }) => duplicates.dismissGroups(input.groupKeys, ctx.auth)),

  restoreGroups: authProcedure
    .input(GroupKeysObj)
    .mutation(({ input, ctx }) => duplicates.restoreGroups(input.groupKeys, ctx.auth)),
});
