import { TEST_DEFAULT_SCOPE_KEY } from '../app/lib/tenant-context';

// Specs may read and write every workspace's rows directly. Requests through the HTTP server and the
// blocks under runWithTenant are limited as they are in production.
(globalThis as Record<symbol, unknown>)[TEST_DEFAULT_SCOPE_KEY] = true;
