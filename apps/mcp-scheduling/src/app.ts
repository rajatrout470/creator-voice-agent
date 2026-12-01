import {
  AuditService,
  AvailabilityService,
  BookingService,
  CallbackService,
  ContactService,
  FaqService,
  LeadService,
  NotificationService,
  type CalendarPort,
  type MessagingPort,
} from '@cva/core';
import type { Database } from '@cva/db';
import type { Clock, Logger } from '@cva/shared';
import { createExecutor } from './execute.js';
import { createHandlers, type Services } from './handlers.js';
import { createMcpServer } from './server.js';

export interface AppOptions {
  database: Database;
  calendar: CalendarPort;
  messaging: MessagingPort;
  clock: Clock;
  log: Logger;
  secret: string;
  timeoutMs?: number;
}

export function createApp({
  database,
  calendar,
  messaging,
  clock,
  log,
  secret,
  timeoutMs,
}: AppOptions) {
  const { uow, resolver } = database;
  const availability = new AvailabilityService(uow, calendar, clock);
  const services: Services = {
    availability,
    contacts: new ContactService(uow, resolver, clock),
    leads: new LeadService(uow),
    bookings: new BookingService(uow, availability, clock),
    notifications: new NotificationService(uow, messaging, clock),
    callbacks: new CallbackService(uow),
    faqs: new FaqService(uow),
  };
  const audit = new AuditService(uow, clock);
  const execute = createExecutor({
    handlers: createHandlers(services),
    contacts: services.contacts,
    audit,
    log,
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
  });
  const server = createMcpServer({ secret, execute, ping: () => database.ping(), log });
  return { services, audit, server };
}
