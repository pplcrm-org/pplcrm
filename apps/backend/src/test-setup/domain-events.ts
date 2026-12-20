import { installDomainEventSubscribers } from '../app/modules/event-subscribers';

// Specs call controllers directly, without `main.ts`. Register the same reactions to announced
// events (automations, Zapier) that the server registers at startup; without this an announced
// event throws, because announcing to nobody would silently switch every automation off.
installDomainEventSubscribers();
