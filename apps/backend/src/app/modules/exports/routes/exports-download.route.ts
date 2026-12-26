import type { FastifyPluginCallback, FastifyRequest } from 'fastify';
import { StorageService } from '../../../lib/storage.service';
import { ExportsRepo } from '../repositories/exports.repo';
import { authenticateRest } from '../../../lib/rest-auth';
import { attachmentDisposition } from '../../../lib/download-headers';
import { canAccessExport } from '../controller';

const storageService = new StorageService();
const exportsRepo = new ExportsRepo();

const exportsDownloadRoute: FastifyPluginCallback = (fastify, _, done) => {
  fastify.get('/download/:id', async (req: FastifyRequest, reply) => {
    // Authorization header only — session JWTs in the query string are
    // deliberately not accepted because URLs leak into history and logs.
    const authResult = await authenticateRest(req);
    if (!authResult.ok) {
      return reply.status(authResult.status).send({ error: authResult.error });
    }

    const { id } = req.params as { id: string };
    const exportRecord = await exportsRepo.getById(id, authResult.auth.tenant_id);

    if (!exportRecord) {
      return reply.status(404).send({ error: 'We couldn’t find that export. It may have been deleted.' });
    }
    // SECURITY: the lookup above is scoped to the tenant only, and `data_exports.id` is a
    // sequence value, so a member could walk the ids and download a colleague's CSV. The delete
    // path already required ownership or a privileged role; apply the same rule here, from the
    // one shared predicate.
    if (!canAccessExport(exportRecord, authResult.auth)) {
      return reply.status(403).send({ error: 'You can only download your own exports.' });
    }
    if (exportRecord.status !== 'completed') {
      return reply.status(409).send({ error: 'This export is not ready yet. Try again in a minute.' });
    }
    if (!exportRecord.storage_key) {
      return reply
        .status(404)
        .send({ error: 'The file of this export is no longer available. Export again to get a new one.' });
    }

    try {
      // The export job streams arbitrarily large CSVs into storage, so the download must
      // stream back out — buffering here would cost ~2× the file per request.
      const { stream, contentLength } = await storageService.downloadStream(exportRecord.storage_key);
      reply.type('text/csv; charset=utf-8');
      reply.header('Content-Disposition', attachmentDisposition(exportRecord.file_name));
      if (contentLength != null) {
        reply.header('Content-Length', contentLength);
      }
      return reply.send(stream);
    } catch (err) {
      fastify.log.error(err);
      return reply.status(500).send({ error: 'We couldn’t download the export. Try again.' });
    }
  });

  done();
};

export default exportsDownloadRoute;
