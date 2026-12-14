import type { Ticket } from './tracker.js';

// A ticket with nothing but an id, for tests.
export const ticketOf = (id: string, over: Partial<Ticket> = {}): Ticket => ({
  id,
  url: `https://tracker.example/${id}`,
  summary: `summary ${id}`,
  description: '',
  projects: [],
  tags: [],
  createdAt: '',
  reporter: '',
  fields: [],
  links: [],
  ...over,
});
