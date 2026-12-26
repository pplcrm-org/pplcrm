import {
  BlobServiceClient,
  BlobSASPermissions,
  generateBlobSASQueryParameters,
  SASProtocol,
  StorageSharedKeyCredential,
} from '@azure/storage-blob';

const connectionString = process.env.AZURE_STORAGE_CONNECTION_STRING || 'UseDevelopmentStorage=true';
const containerName = process.env.AZURE_STORAGE_CONTAINER || 'uploads';

async function main() {
  const serviceClient = BlobServiceClient.fromConnectionString(connectionString);
  const containerClient = serviceClient.getContainerClient(containerName);
  await containerClient.createIfNotExists();

  await serviceClient.setProperties({
    cors: [
      {
        allowedOrigins: '*',
        allowedMethods: 'GET,HEAD,POST,PUT,DELETE,OPTIONS',
        allowedHeaders: '*',
        exposedHeaders: '*',
        maxAgeInSeconds: 3600,
      },
    ],
  });

  const { credential } = serviceClient;
  if (!(credential instanceof StorageSharedKeyCredential)) {
    throw new Error('AZURE_STORAGE_CONNECTION_STRING must hold an account key, which signs the URL.');
  }

  const sas = generateBlobSASQueryParameters(
    {
      containerName,
      permissions: BlobSASPermissions.parse('cw'),
      expiresOn: new Date(new Date().valueOf() + 60 * 60 * 1000),
      protocol: SASProtocol.HttpsAndHttp,
    },
    credential,
  ).toString();

  // eslint-disable-next-line no-console
  console.log(`SAS URL for container '${containerName}':`);
  // eslint-disable-next-line no-console
  console.log(`${containerClient.url}?${sas}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
